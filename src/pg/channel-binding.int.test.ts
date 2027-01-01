// What a login says about the certificate of the server, and who is found out. It runs against a server
// with TLS of its own: the development server has none. `test/connection-native.int.test.ts` compiles
// this file and runs it again as a native executable.
//
// A session does not tell which mechanism opened it. The tests know it from someone who listens in
// between with the certificate of the server itself, so that neither side can notice.
import assert from "node:assert/strict"
import { test } from "node:test"
import { connectionErrorOf, patient, readValue, same } from "../../test/helpers/connection.ts"
import { eavesdrop, listen, serverMessage } from "../../test/helpers/servers.ts"
import { tlsServerUser, useTlsServer } from "../../test/helpers/tls-server.ts"
import {
  type ChannelBinding,
  type ConnectionTarget,
  channelBindings,
  type SslMode,
} from "../core/connection.ts"
import { connect } from "./connection.ts"
import { encodeSslRequest } from "./protocol/encode.ts"

const server = useTlsServer()
const { user, password, database } = tlsServerUser

function targetOn(
  port: number,
  channelBinding: ChannelBinding | undefined,
  sslMode: SslMode = "require",
): ConnectionTarget {
  const host = "localhost"
  return { host, port, database, user, sslMode, sslRootCert: null, readOnly: false, channelBinding }
}

/** Logs in, and checks that the session works, is encrypted and has nothing to say. */
async function logIn(target: ConnectionTarget): Promise<void> {
  const connection = await connect(target, password, patient)
  try {
    assert.equal(connection.server.encrypted, true)
    same(connection.warnings, [])
    assert.equal(
      await readValue(connection, "SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()"),
      "t",
    )
  } finally {
    await connection.close()
  }
}

const bound = "SCRAM-SHA-256-PLUS\0"
const plain = "SCRAM-SHA-256\0"

test("the password is stored for SCRAM", () => {
  assert.match(server.run("SELECT rolpassword FROM pg_authid WHERE rolname = 'ada'"), /^SCRAM/)
})

test("prefer, the default, and require bind the login to the certificate", async () => {
  for (const mode of [undefined, "prefer", "require"] as const) {
    await logIn(targetOn(server.port, mode))
    const between = await eavesdrop(server.port, "server")
    await logIn(targetOn(between.port, mode))
    const heard = between.heard()
    assert.ok(heard.includes(bound), `${mode} did not use channel binding`)
    assert.ok(heard.includes("p=tls-server-end-point,,n=,r="))
    assert.ok(!heard.includes(plain))
  }
})

test("disable logs in without it", async () => {
  await logIn(targetOn(server.port, "disable"))
  const between = await eavesdrop(server.port, "server")
  await logIn(targetOn(between.port, "disable"))
  const heard = between.heard()
  assert.ok(heard.includes(plain))
  assert.ok(heard.includes("n,,n=,r="))
  assert.ok(!heard.includes(bound))
})

test("a certificate signed with a longer hash is bound with that hash", async () => {
  await server.present("sha384")
  try {
    await logIn(targetOn(server.port, "require"))
  } finally {
    await server.present("server")
  }
})

test("someone in between with another certificate is refused, unless it is disabled", async () => {
  // `require` of sslmode accepts any certificate, and `prefer` could go on without encryption.
  for (const sslMode of ["require", "prefer"] as const) {
    for (const mode of ["require", "prefer"] as const) {
      const between = await eavesdrop(server.port, "self-signed")
      const error = await connectionErrorOf(
        connect(targetOn(between.port, mode, sslMode), password, patient),
      )
      assert.equal(error.problem, "login", error.message)
      assert.match(error.message, /something between you and the server decrypts what you send/)
      assert.ok(!between.heard().includes(password))
    }
  }
  const between = await eavesdrop(server.port, "self-signed")
  await logIn(targetOn(between.port, "disable"))
})

test("someone in between who hides the offer of the server is found out", async () => {
  const onlyPlain = serverMessage("R", `\0\0\0\x0a${plain}\0`)
  const hide = (bytes: Buffer) => (bytes.includes(bound) ? onlyPlain : bytes)
  for (const [mode, message] of [
    ["require", /did not offer to bind the login.*no password was sent/],
    // The server learns that its offer was not seen, and refuses.
    ["prefer", /something between you and the server decrypts what you send/],
  ] as const) {
    const between = await eavesdrop(server.port, "self-signed", hide)
    const error = await connectionErrorOf(
      connect(targetOn(between.port, mode, "prefer"), password, patient),
    )
    assert.equal(error.problem, "login", error.message)
    assert.match(error.message, message)
    assert.equal(between.heard().includes(plain), mode === "prefer")
  }
})

test("require without encryption is refused before anything about the user is sent", async () => {
  for (const sslMode of ["disable", "prefer"] as const) {
    const received: Buffer[] = []
    const port = await listen((socket) => {
      socket.on("data", (chunk: Buffer) => {
        received.push(chunk)
        // It has no TLS.
        socket.write("N")
      })
    })
    const error = await connectionErrorOf(
      connect(targetOn(port, "require", sslMode), password, patient),
    )
    assert.equal(error.problem, "tls")
    assert.match(error.message, /is not encrypted, and channel_binding=require needs it/)
    const expected = sslMode === "disable" ? "" : encodeSslRequest().toString("hex")
    assert.equal(Buffer.concat(received).toString("hex"), expected)
  }
  // A server with TLS that is asked not to use it.
  const error = await connectionErrorOf(
    connect(targetOn(server.port, "require", "disable"), password, patient),
  )
  assert.match(error.message, /is not encrypted/)
})

test("without encryption, the other modes log in with plain SCRAM", async () => {
  for (const mode of channelBindings) {
    if (mode !== "require") {
      const connection = await connect(targetOn(server.port, mode, "disable"), password, patient)
      assert.equal(connection.server.encrypted, false)
      await connection.close()
    }
  }
})
