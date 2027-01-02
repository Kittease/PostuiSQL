// Connects to servers of MySQL that do not encrypt, and prints what the user is told of it.
import { type AddressInfo, createServer } from "node:net"
import { openSession } from "../../../src/engines/mysql/client/session.ts"
import { framed, greetingPacket, okPacket, startFakeMysql } from "../../helpers/fake-mysql.ts"

export const expected = [
  "no TLS: 0 warnings",
  "a handshake that fails: 1 warning",
  "PostuiSQL connected without encryption, which sslmode=require would refuse.",
  "says why: true",
]

async function attempt(name: string, port: number): Promise<void> {
  const session = await openSession(
    {
      host: "localhost",
      port,
      database: "shop",
      user: "ada",
      sslMode: "prefer",
      sslRootCert: null,
      readOnly: false,
    },
    "s3cret",
    { allowCleartextPassword: false, timeoutMs: 60_000 },
  )
  const { warnings } = session
  console.log(`${name}: ${warnings.length} warning${warnings.length === 1 ? "" : "s"}`)
  for (const warning of warnings) {
    // The rest has the words of the TLS of Node, or of scriptc.
    console.log(warning.slice(0, warning.indexOf(". ") + 1))
    console.log(`says why: ${/could not be encrypted: \S[^\n]*\. Check the TLS/.test(warning)}`)
  }
  await session.close()
}

/** Prints what each connection says. */
export async function run(): Promise<void> {
  const without = await startFakeMysql({ answers: [[okPacket]] })
  await attempt("no TLS", without.port)
  without.stop()

  const destroyers: (() => void)[] = []
  // It offers encryption, then answers the handshake with something else.
  const server = createServer((socket) => {
    destroyers.push(() => socket.destroy())
    socket.on("error", () => {})
    socket.write(framed(greetingPacket({ tls: "server" }), 0))
    socket.once("data", (first: Buffer) => {
      const asksForTls = (first.readUInt32LE(4) & 0x800) !== 0
      socket.write(asksForTls ? Buffer.from("not TLS at all") : framed(okPacket, 2))
    })
  })
  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port))
  })
  await attempt("a handshake that fails", port)
  server.close()
  for (const destroy of destroyers) {
    destroy()
  }
}
