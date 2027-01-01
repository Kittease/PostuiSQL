// Logs in to servers that ask for the password in every way, with and without encryption, and prints
// how each login ended and whether the password could be read.
import { fileURLToPath } from "node:url"
import { ConnectionError, type SslMode } from "../../../src/core/index.ts"
import { openSession } from "../../../src/engines/mysql/client/session.ts"
import { MysqlError } from "../../../src/engines/mysql/errors.ts"
import {
  errorPacket,
  type FakeMysqlOptions,
  morePacket,
  okPacket,
  startFakeMysql,
  switchPacket,
} from "../../helpers/fake-mysql.ts"

export const expected = [
  "caching_sha2_password, require: login, 1 message, readable: false",
  "caching_sha2_password, require, consent: open, 1 warning, 2 messages, readable: true",
  "caching_sha2_password, verify-full: open, 0 warnings, 2 messages, readable: true",
  "mysql_clear_password, disable: login, 1 message, readable: false",
  "client_ed25519, disable: open, 0 warnings, 2 messages, readable: false",
  "wrong password, disable: error 1045 wrong-password, 1 message, readable: false",
  "a file, disable: protocol",
]

const password = "s3cret-é 🐬"
const authority = fileURLToPath(new URL("../../fixtures/tls/ca.crt", import.meta.url))
const longNonce = Buffer.from("abcdefghijklmnopqrstuvwxyz012345", "latin1")

const plural = (count: number, name: string) => `${count} ${name}${count === 1 ? "" : "s"}`

async function attempt(
  name: string,
  sslMode: SslMode,
  options: FakeMysqlOptions,
  allowCleartextPassword = false,
): Promise<void> {
  const server = await startFakeMysql(options)
  const sslRootCert = sslMode === "verify-full" ? authority : null
  const { port } = server
  const target = { host: "localhost", port, database: "shop", user: "ada", sslMode, sslRootCert }
  let end: string
  try {
    const session = await openSession({ ...target, readOnly: false }, password, {
      allowCleartextPassword,
      timeoutMs: 60_000,
    })
    end = `open, ${plural(session.warnings.length, "warning")}`
    await session.close()
  } catch (error) {
    end =
      error instanceof ConnectionError
        ? error.problem
        : error instanceof MysqlError
          ? `error ${error.code} ${error.problem}`
          : String(error)
  }
  // The goodbye is not a part of the login, and can come later.
  const messages = server.received.filter((message) => message.length !== 1 || message[0] !== 1)
  const readable = messages.some((message) => message.includes(Buffer.from(password, "utf8")))
  const mode = `${sslMode}${allowCleartextPassword ? ", consent" : ""}`
  console.log(
    `${name}, ${mode}: ${end}, ${plural(messages.length, "message")}, readable: ${readable}`,
  )
  server.stop()
}

/** Prints how each login ends. */
export async function run(): Promise<void> {
  const tls = "server"
  const caching: FakeMysqlOptions = {
    plugin: "caching_sha2_password",
    answers: [[morePacket(Buffer.from([4]))], [okPacket]],
  }
  await attempt("caching_sha2_password", "disable", caching)
  for (const consent of [false, true]) {
    await attempt("caching_sha2_password", "require", { ...caching, tls }, consent)
  }
  await attempt("caching_sha2_password", "verify-full", { ...caching, tls })

  const clear = { answers: [[switchPacket("mysql_clear_password")], [okPacket]] }
  await attempt("mysql_clear_password", "disable", clear)
  await attempt("mysql_clear_password", "prefer", { ...clear, tls })

  for (const [plugin, nonce] of [
    ["client_ed25519", longNonce],
    ["mysql_native_password", longNonce.subarray(0, 20)],
  ] as const) {
    await attempt(plugin, "disable", { answers: [[switchPacket(plugin, nonce)], [okPacket]] })
  }
  const salt = Buffer.from("P\x00sixteen bytes long", "latin1")
  const parsec = [[switchPacket("parsec", longNonce)], [morePacket(salt)], [okPacket]]
  await attempt("parsec", "disable", { answers: parsec })

  const refusal = errorPacket(1045, "28000", "Access denied for user 'ada'")
  await attempt("wrong password", "disable", { answers: [[refusal]] })
  await attempt("self-signed", "verify-full", { ...clear, tls: "self-signed" })

  const file = Buffer.from("\xfb/etc/passwd", "latin1")
  const server = await startFakeMysql({ answers: [[okPacket], [file]] })
  const { port } = server
  const session = await openSession(
    {
      host: "localhost",
      port,
      database: "",
      user: "ada",
      sslMode: "disable",
      sslRootCert: null,
      readOnly: false,
    },
    password,
    { allowCleartextPassword: false },
  )
  try {
    await session.query("SELECT 1")
  } catch (error) {
    const problem = error instanceof ConnectionError ? error.problem : "another error"
    console.log(`a file, disable: ${problem}`)
    console.log(String(error))
  }
  server.stop()
}
