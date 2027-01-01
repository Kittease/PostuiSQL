// Gives up connections to an encrypted server of PostgreSQL as their handshake ends.
import { readFileSync } from "node:fs"
import { type AddressInfo, createServer } from "node:net"
import { TLSSocket } from "node:tls"
import { fileURLToPath } from "node:url"
import type { ConnectionTarget } from "../../../src/core/connection.ts"
import { connect } from "../../../src/pg/connection.ts"
import { openSocket, SocketList } from "../../../src/pg/socket.ts"
import { allGivenUp, giveUp } from "../../helpers/handshakes.ts"

export const expected = allGivenUp

/** Prints how many connections were given up. */
export async function run(): Promise<void> {
  const path = fileURLToPath(new URL("../../fixtures/tls/server.crt", import.meta.url))
  const cert = readFileSync(path)
  const key = readFileSync(path.replace(/crt$/, "key"))
  const destroyers: (() => void)[] = []
  // It accepts to encrypt, then reads the login and never answers.
  const server = createServer((socket) => {
    destroyers.push(() => socket.destroy())
    // The client may leave at any time.
    socket.on("error", () => {})
    socket.once("data", () => {
      socket.write("S")
      const secure = new TLSSocket(socket, { isServer: true, cert, key })
      secure.on("error", () => {})
      secure.on("data", () => {})
    })
  })
  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port))
  })
  const targetOf = (user: string): ConnectionTarget => ({
    host: "localhost",
    port,
    database: "shop",
    user,
    sslMode: "require",
    sslRootCert: null,
    readOnly: false,
  })
  await giveUp({
    openSocket: async () => {
      const sockets = new SocketList()
      await openSocket(targetOf("ada"), "require", (socket) => sockets.add(socket))
      return () => sockets.destroy()
    },
    refuse: () => connect(targetOf("a\0da"), null),
    connect: (signal) => connect(targetOf("ada"), null, { signal, timeoutMs: 0 }),
  })
  server.close()
  for (const destroy of destroyers) {
    destroy()
  }
}
