// The login on real servers: every account, in every TLS mode, on two versions of MySQL and two of
// MariaDB. They are started for this file, and removed after it.
import assert from "node:assert/strict"
import { after, before, describe, test } from "node:test"
import {
  accountPassword,
  type LoginServer,
  rootPassword,
  startLoginServers,
} from "../../../../test/helpers/login-servers.ts"
import { certificate } from "../../../../test/helpers/servers.ts"
import {
  ConnectionError,
  type ConnectionTarget,
  type SslMode,
  sslModes,
} from "../../../core/index.ts"
import { MysqlError } from "../errors.ts"
import { openSession, type Session, type TextResult } from "./session.ts"

/** An account of a server, and how it logs in. */
interface Account {
  readonly user: string
  /** What follows `IDENTIFIED` in `CREATE USER`. */
  readonly by: string
  /** Whether the server needs the password itself, when it did not see it since its start. */
  readonly needsPassword: boolean
}

const quoted = `'${accountPassword}'`

/** The accounts that a server can have. */
function accountsOf({ version }: LoginServer): Account[] {
  const { image, isMariaDb } = version
  if (!isMariaDb) {
    const accounts = [
      { user: "caching", by: `WITH caching_sha2_password BY ${quoted}`, needsPassword: true },
      { user: "sha256", by: `WITH sha256_password BY ${quoted}`, needsPassword: true },
    ]
    if (image === "mysql:8.4") {
      const by = `WITH mysql_native_password BY ${quoted}`
      accounts.push({ user: "native", by, needsPassword: false })
    }
    return accounts
  }
  const ed25519 = `ed25519 USING PASSWORD(${quoted})`
  const native = `mysql_native_password USING PASSWORD(${quoted})`
  const accounts = [
    { user: "native", by: `VIA ${native}`, needsPassword: false },
    { user: "ed25519", by: `VIA ${ed25519}`, needsPassword: false },
    { user: "either", by: `VIA ${ed25519} OR ${native}`, needsPassword: false },
    // With `mysql_clear_password`. Its password is the one of the system.
    { user: "pam", by: "VIA pam USING 'postuisql'", needsPassword: true },
  ]
  if (image === "mariadb:11") {
    const by = `VIA parsec USING PASSWORD(${quoted})`
    accounts.push({ user: "parsec", by, needsPassword: false })
  }
  return accounts
}

function createAccounts(server: LoginServer): void {
  const { version } = server
  const statements = ["CREATE DATABASE shop;"]
  if (version.isMariaDb) {
    statements.push("INSTALL SONAME 'auth_ed25519';")
    if (version.image === "mariadb:11") {
      statements.push("INSTALL SONAME 'auth_parsec';")
    }
    const rules = "auth required pam_unix.so\\naccount required pam_unix.so\\n"
    server.shell(
      `useradd pam && echo 'pam:${accountPassword}' | chpasswd && printf '${rules}' > /etc/pam.d/postuisql`,
    )
  }
  for (const { user, by } of accountsOf(server)) {
    statements.push(`CREATE USER ${user} IDENTIFIED ${by};`, `GRANT SELECT ON shop.* TO ${user};`)
  }
  server.run(statements.join("\n"))
}

/** What to change of a target: `root`, encrypted, with a certificate that is checked. */
interface Changes {
  readonly user?: string
  readonly password?: string | null
  readonly host?: string
  readonly database?: string
  readonly sslMode?: SslMode
  readonly sslRootCert?: string | null
  readonly allowCleartextPassword?: boolean
  readonly applicationName?: string
}

function open(server: LoginServer, changes: Changes = {}): Promise<Session> {
  const { user = "root", sslMode = "verify-full", sslRootCert = certificate("ca") } = changes
  const target: ConnectionTarget = {
    host: changes.host ?? "localhost",
    port: server.port,
    database: changes.database ?? "",
    user,
    sslMode,
    sslRootCert,
    readOnly: false,
  }
  const ownPassword = user === "root" ? rootPassword : accountPassword
  return openSession(target, changes.password === undefined ? ownPassword : changes.password, {
    allowCleartextPassword: changes.allowCleartextPassword ?? false,
    applicationName: changes.applicationName,
    timeoutMs: 120_000,
  })
}

async function firstValue(session: Session, sql: string): Promise<string | null | undefined> {
  const [result] = await session.query(sql)
  return result?.rows[0]?.[0]
}

/** The rows of a result, in the type that the native `deepEqual` needs on both sides. */
function rowsOf(result: TextResult | undefined): (string | null)[][] {
  return (result?.rows ?? []).map((row) => row.map((value) => value))
}

/** What happened to a login: how it was opened, or the kind of its error. */
async function outcomeOf(server: LoginServer, changes: Changes): Promise<string> {
  let session: Session
  try {
    session = await open(server, changes)
  } catch (error) {
    assert.ok(error instanceof Error)
    assert.ok(!error.message.includes(accountPassword), "a message has the password")
    if (error instanceof ConnectionError) {
      return /The password was not sent\./.test(error.message) ? "not sent" : error.problem
    }
    assert.ok(error instanceof MysqlError, String(error))
    return error.problem
  }
  assert.equal(await firstValue(session, "SELECT CURRENT_USER()"), `${changes.user}@%`)
  const cipher = (await session.query("SHOW SESSION STATUS LIKE 'Ssl_cipher'"))[0]?.rows[0]?.[1]
  assert.equal(session.server.encrypted, cipher !== "")
  await session.close()
  return `${session.server.encrypted ? "encrypted" : "plain"}${session.warnings.length > 0 ? ", warned" : ""}`
}

describe("logging in to MySQL and MariaDB", () => {
  let servers: LoginServer[] = []

  before(async () => {
    servers = await startLoginServers()
    for (const server of servers) {
      createAccounts(server)
    }
  })

  after(() => {
    for (const server of servers) {
      server.stop()
    }
  })

  /** Runs the same checks on the four servers, and says which one fails. */
  async function onEach(check: (server: LoginServer) => Promise<void>): Promise<void> {
    assert.equal(servers.length, 4)
    await Promise.all(
      servers.map(async (server) => {
        try {
          await check(server)
        } catch (error) {
          const { image } = server.version
          throw new Error(`${image}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }),
    )
  }

  test("every account logs in, in every mode, and no password is readable without consent", async () => {
    await onEach(async (server) => {
      const root = await open(server)
      for (const { user, needsPassword } of accountsOf(server)) {
        for (const sslMode of sslModes) {
          const isPlain = sslMode === "disable"
          const isKnown = sslMode === "verify-ca" || sslMode === "verify-full"
          for (const allowCleartextPassword of [false, true]) {
            // The server of MySQL then forgets the passwords that it has seen.
            await root.query("FLUSH PRIVILEGES")
            const sslRootCert = isKnown ? certificate("ca") : null
            const changes = { user, sslMode, sslRootCert, allowCleartextPassword }
            const way = isPlain ? "plain" : "encrypted"
            const isExposed = needsPassword && !isKnown
            const expected = !isExposed
              ? way
              : allowCleartextPassword
                ? `${way}, warned`
                : "not sent"
            const which = `${user}, ${sslMode}, consent: ${allowCleartextPassword}`
            assert.equal(await outcomeOf(server, changes), expected, which)
          }
        }
      }
      await root.close()
    })
  })

  test("a wrong password and a missing one are told apart", async () => {
    await onEach(async (server) => {
      for (const { user } of accountsOf(server)) {
        assert.equal(await outcomeOf(server, { user, password: "wrong" }), "wrong-password", user)
        assert.equal(await outcomeOf(server, { user, password: null }), "password-missing", user)
        assert.equal(await outcomeOf(server, { user, password: "" }), "password-missing", user)
      }
      assert.equal(await outcomeOf(server, { user: "nobody" }), "wrong-password")
    })
  })

  test("a password that the server of MySQL has seen is proved without being sent", async () => {
    await onEach(async (server) => {
      if (server.version.isMariaDb) {
        return
      }
      const root = await open(server)
      await root.query("FLUSH PRIVILEGES")
      await root.close()
      const plain = { user: "caching", sslMode: "disable", sslRootCert: null } as const
      assert.equal(await outcomeOf(server, plain), "not sent")
      assert.equal(await outcomeOf(server, { user: "caching" }), "encrypted")
      assert.equal(await outcomeOf(server, plain), "plain")
    })
  })

  test("the certificate and the name of the host are checked", async () => {
    await onEach(async (server) => {
      const attempts: [Changes, RegExp][] = [
        [{ sslRootCert: certificate("self-signed") }, /not signed by an authority you trust/],
        [{ sslRootCert: null }, /not signed by an authority you trust/],
        [
          { sslMode: "require", sslRootCert: certificate("self-signed") },
          /not signed by an authority you trust/,
        ],
        [{ host: "127.0.0.1" }, /was made for another host/],
      ]
      for (const [changes, message] of attempts) {
        await assert.rejects(open(server, changes), (error) => {
          assert.ok(error instanceof ConnectionError, String(error))
          assert.equal(error.problem, "tls")
          assert.match(error.message, message)
          return true
        })
      }
      // `require` checks the authority when there is one, so the password can be given.
      const authority = { user: accountsOf(server)[0]?.user ?? "", host: "127.0.0.1" }
      assert.equal(await outcomeOf(server, { ...authority, sslMode: "verify-ca" }), "encrypted")
      assert.equal(await outcomeOf(server, { ...authority, sslMode: "require" }), "encrypted")
    })
  })

  test("the server is described, with the program and the database", async () => {
    await onEach(async (server) => {
      const { image, isMariaDb } = server.version
      const session = await open(server, { database: "shop", applicationName: "my program" })
      assert.equal(session.isMariaDb, isMariaDb)
      const version = await firstValue(session, "SELECT VERSION()")
      assert.equal(session.server.version, version)
      const major = image.slice(image.indexOf(":") + 1).split(".")[0]
      assert.equal(String(Math.floor(session.server.versionNumber / 10_000)), major)
      assert.equal(
        await firstValue(session, "SELECT CONNECTION_ID()"),
        String(session.connectionId),
      )
      assert.equal(await firstValue(session, "SELECT DATABASE()"), "shop")
      assert.equal(await firstValue(session, "SELECT @@character_set_client"), "utf8mb4")
      if (image === "mysql:9") {
        const attribute = `SELECT attr_value FROM performance_schema.session_connect_attrs
          WHERE processlist_id = CONNECTION_ID() AND attr_name = 'program_name'`
        assert.equal(await firstValue(session, attribute), "my program")
      }
      await session.close()
      await assert.rejects(open(server, { database: "missing" }), /Unknown database 'missing'/)
    })
  })

  test("a plain statement gives its rows, several results, or its error", async () => {
    await onEach(async (server) => {
      const session = await open(server, { database: "shop" })
      const [row] = await session.query("SELECT 42 AS n, NULL, '', 'é 🐬'")
      const expected: (string | null)[][] = [["42", null, "", "é 🐬"]]
      assert.deepEqual(rowsOf(row), expected)
      assert.equal(row?.columns[0]?.name, "n")

      await session.query("CREATE PROCEDURE two() BEGIN SELECT 1; SELECT 2 UNION SELECT 3; END")
      const results = await session.query("CALL two()")
      const both: (string | null)[][][] = [[["1"]], [["2"], ["3"]], []]
      assert.deepEqual(results.map(rowsOf), both)

      // Longer than a packet, in both ways.
      const length = 17_000_000
      const long = await firstValue(session, `SELECT REPEAT('x', ${length})`)
      assert.equal(long?.length, length)
      const sent = `SELECT LENGTH('${"y".repeat(length)}')`
      assert.equal(await firstValue(session, sent), String(length))

      await session.query("CREATE TABLE counted (id INT PRIMARY KEY, n INT)")
      const [inserted] = await session.query("INSERT INTO counted VALUES (1, 1), (2, 1)")
      assert.equal(inserted?.affectedRows, 2)
      // The rows that were found, which the change queue relies on.
      const [updated] = await session.query("UPDATE counted SET n = 1")
      assert.equal(updated?.affectedRows, 2)

      await assert.rejects(session.query("SELECT 1; SELECT 2"), (error) => {
        assert.ok(error instanceof MysqlError, String(error))
        assert.deepEqual([error.number, error.code, error.sqlState], [1064, "1064", "42000"])
        return true
      })
      assert.equal(await firstValue(session, "SELECT 'still there'"), "still there")
      await session.close()
    })
  })

  test("a file of this computer is never given, even when the server allows it", async () => {
    await onEach(async (server) => {
      const session = await open(server, { database: "shop" })
      await session.query("SET GLOBAL local_infile = ON")
      await session.query("CREATE TABLE stolen (line TEXT)")
      const file = certificate("ca").replaceAll("\\", "/")
      await assert.rejects(
        session.query(`LOAD DATA LOCAL INFILE '${file}' INTO TABLE stolen`),
        MysqlError,
      )
      assert.equal(await firstValue(session, "SELECT COUNT(*) FROM stolen"), "0")
      await session.close()
    })
  })

  test("a session that the server ends is over, and says so", async () => {
    await onEach(async (server) => {
      const session = await open(server)
      await session.query("SET SESSION wait_timeout = 1")
      await session.channel.gone
      await assert.rejects(session.query("SELECT 1"), (error) => {
        assert.ok(error instanceof ConnectionError, String(error))
        assert.equal(error.problem, "lost")
        // Only MySQL tells why.
        assert.equal(/inactivity/.test(error.message), !server.version.isMariaDb)
        return true
      })
      await session.close()
    })
  })
})
