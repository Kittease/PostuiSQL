// What a right server never does, against one that does it on purpose.
import assert from "node:assert/strict"
import { after, describe, test } from "node:test"
import { inspect } from "node:util"
import {
  errorPacket,
  type FakeMysql,
  type FakeMysqlOptions,
  fakeNonce,
  framed,
  greetingPacket,
  morePacket,
  okPacket,
  startFakeMysql,
  switchPacket,
} from "../../../../test/helpers/fake-mysql.ts"
import { certificate, closedPort, listen } from "../../../../test/helpers/servers.ts"
import {
  ConnectionError,
  type ConnectionProblem,
  type ConnectionTarget,
  isCancelled,
  RefusedError,
  sslModes,
} from "../../../core/index.ts"
import { MysqlError } from "../errors.ts"
import { openSession, parseVersion, type Session, type SessionSettings } from "./session.ts"
import { provesTheServer } from "./socket.ts"

const password = "s3cret-é"

const stops: (() => void)[] = []
after(() => {
  for (const stop of stops) {
    stop()
  }
})

async function fake(options: FakeMysqlOptions = {}): Promise<FakeMysql> {
  const server = await startFakeMysql(options)
  stops.push(server.stop)
  return server
}

function open(
  port: number,
  changes: Partial<ConnectionTarget> = {},
  settings: Partial<SessionSettings> = {},
  given: string | null = password,
): Promise<Session> {
  const target: ConnectionTarget = {
    host: "localhost",
    port,
    database: "shop",
    user: "ada",
    sslMode: "disable",
    sslRootCert: null,
    readOnly: false,
    ...changes,
  }
  return openSession(target, given, { allowCleartextPassword: false, ...settings })
}

/** Accepts a `ConnectionError`, with a message that never has the password. */
function failsWith(problem: ConnectionProblem, message: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof ConnectionError, String(error))
    assert.equal(error.problem, problem, error.message)
    assert.match(error.message, message)
    assert.doesNotMatch(error.message, /s3cret/)
    return true
  }
}

/** Whether the password is in what a server received. */
const hasPassword = ({ received }: FakeMysql) =>
  received.some((message) => message.includes(Buffer.from(password, "utf8")))

const checked = { sslMode: "verify-full", sslRootCert: certificate("ca") } as const

describe("a server of the other product", () => {
  const mariaDb = "5.5.5-10.11.6-MariaDB-log"

  for (const [version, isMariaDb, message] of [
    [mariaDb, false, /is a server of MariaDB, not of MySQL.*engine = "mariadb".*mariadb:\/\//],
    ["8.4.13", true, /is a server of MySQL, not of MariaDB.*engine = "mysql".*mysql:\/\//],
  ] as const) {
    test(`is refused before it knows who connects: ${version}`, async () => {
      for (const sslMode of ["disable", "prefer"] as const) {
        const server = await fake({ version, tls: "server" })
        await assert.rejects(
          open(server.port, { sslMode }, { isMariaDb }),
          failsWith("protocol", message),
        )
        assert.deepEqual(server.received, [])
        // `prefer` must not try again without encryption.
        assert.equal(server.clients(), 1)
      }
    })
  }

  test("the right one is accepted", async () => {
    for (const [version, isMariaDb] of [
      [mariaDb, true],
      ["8.4.13", false],
    ] as const) {
      const server = await fake({ version, answers: [[okPacket]] })
      const session = await open(server.port, {}, { isMariaDb })
      assert.equal(session.isMariaDb, isMariaDb)
      await session.close()
    }
  })
})

describe("the password", () => {
  const cachingSteps = [[morePacket(Buffer.from([4]))], [okPacket]]
  /** The servers that ask for the password itself. */
  const greedy: [name: string, options: FakeMysqlOptions][] = [
    ["caching_sha2_password", { plugin: "caching_sha2_password", answers: cachingSteps }],
    ["sha256_password", { answers: [[switchPacket("sha256_password")], [okPacket]] }],
    ["mysql_clear_password", { answers: [[switchPacket("mysql_clear_password")], [okPacket]] }],
  ]

  for (const [name, options] of greedy) {
    test(`${name} does not get it from a server that is not checked`, async () => {
      const plain = await fake(options)
      await assert.rejects(open(plain.port), failsWith("login", /is not encrypted.*was not sent/))
      // The login alone: not even the key of the server was asked for.
      assert.equal(plain.received.length, 1)
      assert.equal(hasPassword(plain), false)

      for (const sslMode of ["prefer", "require"] as const) {
        const encrypted = await fake({ ...options, tls: "server" })
        await assert.rejects(
          open(encrypted.port, { sslMode }),
          failsWith("login", /does not prove which server it is.*was not sent/),
        )
        assert.equal(hasPassword(encrypted), false)
        // `prefer` must not try again without encryption.
        assert.equal(encrypted.clients(), 1)
      }
    })

    test(`${name} gets it from a server that is checked, or with consent`, async () => {
      const known = await fake({ ...options, tls: "server" })
      const session = await open(known.port, checked)
      assert.equal(hasPassword(known), true)
      assert.deepEqual(session.warnings, [])
      await session.close()

      const unknown = await fake({ ...options, tls: "self-signed" })
      const settings = { allowCleartextPassword: true }
      const accepted = await open(unknown.port, { sslMode: "require" }, settings)
      assert.equal(hasPassword(unknown), true)
      assert.equal(accepted.warnings.length, 1)
      assert.match(accepted.warnings[0] ?? "", /certificate was not checked/)
      await accepted.close()
    })
  }

  test("a server cannot get it by asking again with another plugin", async () => {
    const answers = [
      [switchPacket("mysql_native_password")],
      [switchPacket("caching_sha2_password")],
      [switchPacket("mysql_clear_password")],
      [okPacket],
    ]
    const server = await fake({ answers, tls: "server" })
    await assert.rejects(open(server.port, { sslMode: "require" }), failsWith("login", /not sent/))
    assert.equal(server.received.length, 3)
    assert.equal(hasPassword(server), false)
  })

  test("it is not in a session that is printed", async () => {
    const server = await fake({ answers: [[okPacket]] })
    const session = await open(server.port)
    assert.doesNotMatch(inspect(session, { depth: 9 }) + JSON.stringify(session), /s3cret/)
    await session.close()
  })

  test("a server that wants one when there is none is told apart", async () => {
    const refusal = errorPacket(1045, "28000", "Access denied for user 'ada' (using password: NO)")
    const server = await fake({ answers: [[refusal]] })
    for (const given of [null, ""]) {
      await assert.rejects(
        open(server.port, {}, {}, given),
        failsWith("password-missing", /asks for the password of ada/),
      )
    }
    await assert.rejects(open(server.port), (error) => {
      assert.ok(error instanceof MysqlError, String(error))
      assert.deepEqual([error.problem, error.code], ["wrong-password", "1045"])
      return true
    })
  })
})

describe("encryption", () => {
  test("prefer goes without when the server has none or fails to set it up", async () => {
    const without = await fake({ answers: [[okPacket]] })
    const session = await open(without.port, { sslMode: "prefer" })
    assert.equal(session.server.encrypted, false)
    assert.equal(without.clients(), 1)
    assert.deepEqual(session.warnings, [])
    await session.close()

    // It offers encryption, then leaves the client that asks for it.
    let clients = 0
    const port = await listen((socket) => {
      clients += 1
      const attempt = clients
      socket.write(framed(greetingPacket({ tls: "server" }), 0))
      socket.once("data", () => {
        if (attempt === 1) {
          socket.destroy()
        } else {
          socket.write(framed(okPacket, 2))
        }
      })
    })
    const second = await open(port, { sslMode: "prefer" })
    assert.equal(second.server.encrypted, false)
    assert.equal(clients, 2)
    assert.equal(second.warnings.length, 1)
    assert.match(
      second.warnings[0] ?? "",
      /^PostuiSQL connected without encryption, which sslmode=require would refuse\. The connection to localhost:\d+ could not be encrypted: [^\n]+\. Check the TLS settings of the server\.$/,
    )
    await second.close()
  })

  test("the other modes refuse a server without encryption before they send anything", async () => {
    const server = await fake({ answers: [[okPacket]] })
    for (const sslMode of ["require", "verify-ca", "verify-full"] as const) {
      await assert.rejects(
        open(server.port, { sslMode, sslRootCert: certificate("ca") }),
        failsWith("tls", new RegExp(`does not offer encryption, which sslmode=${sslMode} needs`)),
      )
    }
    assert.deepEqual(server.received, [])
  })

  test("a certificate that is not signed by the authority is refused", async () => {
    const server = await fake({ tls: "self-signed", answers: [[okPacket]] })
    for (const sslMode of ["require", "verify-ca", "verify-full"] as const) {
      await assert.rejects(
        open(server.port, { sslMode, sslRootCert: certificate("ca") }),
        failsWith("tls", /not signed by an authority you trust/),
      )
    }
    assert.deepEqual(server.received, [])
  })

  test("only some modes prove which server it is", () => {
    const own = certificate("ca")
    const proofs = (sslRootCert: string | null) =>
      sslModes.filter((sslMode) => provesTheServer(sslRootCert, sslMode))
    assert.deepEqual(proofs(own), ["require", "verify-ca", "verify-full"])
    // The authorities of the system sign the certificate of anybody: only its name tells.
    assert.deepEqual(proofs(null), ["verify-full"])
    assert.deepEqual(proofs("system"), ["verify-full"])
  })

  test("a wrong sslrootcert is told before anything is sent", async () => {
    const server = await fake({ tls: "server" })
    const sslMode = "verify-full"
    await assert.rejects(
      open(server.port, { sslMode, sslRootCert: "/missing/ca.crt" }),
      failsWith("tls", /\/missing\/ca\.crt cannot be read/),
    )
    const key = certificate("server").replace(/crt$/, "key")
    await assert.rejects(
      open(server.port, { sslMode, sslRootCert: key }),
      failsWith("tls", /holds no certificate/),
    )
    assert.equal(server.clients(), 0)
  })
})

describe("the server", () => {
  test("is described from its greeting", async () => {
    const versions: [string, string, number, boolean][] = [
      ["8.4.13", "8.4.13", 80413, false],
      ["5.5.5-10.11.20-MariaDB-ubu2204", "10.11.20-MariaDB-ubu2204", 101120, true],
      ["11.8.10-MariaDB", "11.8.10-MariaDB", 110810, true],
    ]
    for (const [greeted, version, versionNumber, isMariaDb] of versions) {
      const server = await fake({ version: greeted, answers: [[okPacket]] })
      const session = await open(server.port)
      assert.deepEqual(session.server, { version, versionNumber, encrypted: false })
      assert.equal(session.isMariaDb, isMariaDb)
      assert.equal(session.connectionId, 7)
      await session.close()
    }
    assert.equal(parseVersion("9.7"), 90700)
    assert.equal(parseVersion("unknown"), 0)
  })

  test("is refused when it is too old, or is another program", async () => {
    const old = await fake({ without: 0x1000000 })
    await assert.rejects(open(old.port), failsWith("protocol", /too old/))
    const stranger = failsWith("protocol", /did not answer like a MySQL or MariaDB server/)
    for (const greeting of [
      Buffer.from("SSH-2.0-OpenSSH_9.9\r\n"),
      framed(Buffer.from([9, 1, 2, 3]), 0),
      framed(greetingPacket().subarray(0, 30), 0),
      // Something that was added before the encryption.
      Buffer.concat([framed(greetingPacket({ tls: "server" }), 0), framed(okPacket, 2)]),
    ]) {
      const server = await fake({ greeting })
      await assert.rejects(open(server.port, { sslMode: "prefer" }), stranger)
      assert.deepEqual(server.received, [])
    }
  })

  test("can refuse us before the login", async () => {
    const refusal = errorPacket(1130, "", "Host '10.0.0.1' is not allowed to connect")
    const server = await fake({ greeting: framed(refusal, 0) })
    await assert.rejects(open(server.port), (error) => {
      assert.ok(error instanceof MysqlError, String(error))
      assert.deepEqual([error.problem, error.sqlState], ["login", ""])
      assert.equal(error.message, "Host '10.0.0.1' is not allowed to connect")
      return true
    })
  })

  test("that cannot be reached, hangs up or stays silent is named", async () => {
    const closed = await closedPort()
    await assert.rejects(open(closed), failsWith("unreachable", /refused the connection/))
    await assert.rejects(
      open(3306, { host: "no-such-host.invalid" }),
      failsWith("unreachable", /no-such-host\.invalid/),
    )
    const hangsUp = await listen((socket) => socket.destroy())
    await assert.rejects(open(hangsUp), failsWith("unreachable", /closed the connection/))
    const leaves = await fake({ answers: [[]], leaves: true })
    await assert.rejects(open(leaves.port), failsWith("lost", /connection to the server was lost/))

    const silent = [await listen(() => {}), (await fake()).port]
    for (const port of silent) {
      await assert.rejects(open(port, {}, { timeoutMs: 100 }), failsWith("timeout", /in time/))
    }
  })

  test("is left when the user gives up", async () => {
    const server = await fake()
    const abort = new AbortController()
    const attempt = assert.rejects(
      open(server.port, {}, { signal: abort.signal, timeoutMs: 0 }),
      isCancelled,
    )
    while (server.received.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    abort.abort()
    await attempt
    await server.left
    await assert.rejects(open(server.port, {}, { signal: abort.signal }), isCancelled)
    assert.equal(server.clients(), 1)
  })

  test("a missing Unix socket is named", { skip: process.platform === "win32" }, async () => {
    await assert.rejects(
      open(3306, { host: "/no/such/mysql.sock", sslMode: "verify-full" }),
      failsWith("unreachable", /no socket at \/no\/such\/mysql\.sock/),
    )
  })

  test("a name cannot hide another one", async () => {
    const server = await fake({ answers: [[okPacket]] })
    await assert.rejects(open(server.port, { user: "ada\0root" }), RefusedError)
    assert.deepEqual(server.received, [])
  })
})

describe("a statement", () => {
  const login = [okPacket]

  test("never gives a file of this computer", async () => {
    // What a server sends to read /etc/passwd of its clients, which never said that it could.
    const request = Buffer.from("\xfb/etc/passwd", "latin1")
    const server = await fake({ answers: [login, [request], [okPacket]] })
    const session = await open(server.port)
    await assert.rejects(
      session.query("SELECT 1"),
      failsWith("protocol", /asked for a file of this computer, and PostuiSQL never sends one/),
    )
    await server.left
    assert.equal(server.received.length, 2)
    const flags = server.received[0]?.readUInt32LE(0) ?? 0
    assert.equal(flags & 0x80, 0, "the flag for local files")
    assert.equal(flags & 0x10000, 0, "the flag for several statements")
    assert.equal(session.channel.ended, true)
  })

  test("that is cut closes the connection rather than giving wrong rows", async () => {
    const server = await fake({ answers: [login, [Buffer.from([1]), Buffer.from([3, 1])]] })
    const session = await open(server.port)
    await assert.rejects(session.query("SELECT 1"), failsWith("protocol", /is cut/))
    await assert.rejects(session.query("SELECT 1"), failsWith("protocol", /is cut/))
  })

  test("is refused when the server left meanwhile, with the reason it gave", async () => {
    const reason = errorPacket(4031, "HY000", "Disconnected because of inactivity.")
    const server = await fake({ answers: [[okPacket, reason]] })
    const session = await open(server.port)
    await session.channel.gone
    await assert.rejects(session.query("SELECT 1"), failsWith("lost", /because of inactivity/))
  })

  test("is refused once the session is closed, which the server is told", async () => {
    const server = await fake({ answers: [login] })
    const session = await open(server.port)
    await Promise.all([session.close(), session.close()])
    await assert.rejects(session.query("SELECT 1"), failsWith("closed", /closed/))
    assert.deepEqual(server.received[1], Buffer.from([1]))
  })
})

test("the nonce of the fake server has the length of a real one", () => {
  assert.equal(fakeNonce.length, 20)
})

test("a session that serves another one is encrypted like it, or sends nothing", async () => {
  const plain = await fake({ answers: [[okPacket]] })
  await assert.rejects(
    open(plain.port, { sslMode: "prefer" }, { encrypted: true }),
    failsWith("tls", /no longer offers encryption/),
  )
  assert.equal(plain.received.length, 0)
  const session = await open(plain.port, { sslMode: "prefer" }, { encrypted: false })
  assert.equal(session.server.encrypted, false)
  await session.close()
})
