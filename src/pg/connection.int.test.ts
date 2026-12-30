// Runs against the development server. `test/connection-native.int.test.ts` compiles this file and
// runs it again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createTestDatabase } from "../../test/helpers/db.ts"
import { certificate, listenWithTls } from "../../test/helpers/servers.ts"
import type { Connection, ConnectionTarget, SslMode, TransactionState } from "../core/connection.ts"
import { ConnectionError, PgError, RefusedError } from "../core/errors.ts"
import type { ResultSet } from "../core/result.ts"
import { type ConnectOptions, connect } from "./connection.ts"
import { parseConnectionString, resolveParams } from "./params.ts"

const db = createTestDatabase()

/** The test database, with some fields replaced. */
function targetWith(changes: Partial<ConnectionTarget> = {}): ConnectionTarget {
  const params = resolveParams({ explicit: parseConnectionString(db.url()).options })
  return {
    host: changes.host ?? params.host,
    port: changes.port ?? params.port,
    database: changes.database ?? params.database,
    user: changes.user ?? params.user,
    sslMode: changes.sslMode ?? "prefer",
    sslRootCert: changes.sslRootCert ?? null,
    readOnly: changes.readOnly ?? false,
  }
}

/** Gives a connection to `use`, then closes it. */
async function withConnection(
  target: ConnectionTarget,
  use: (connection: Connection) => Promise<void>,
  options: ConnectOptions = {},
): Promise<void> {
  const connection = await connect(target, "postuisql", options)
  try {
    await use(connection)
  } finally {
    await connection.close()
  }
}

/** Waits for `promise` to reject and returns the error. */
async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error("It did not fail.")
}

/** Compares two values of one type, which scriptc needs to compile the comparison. */
function same<T>(actual: T, expected: T): void {
  assert.deepEqual(actual, expected)
}

async function pgErrorOf(promise: Promise<unknown>): Promise<PgError> {
  const error = await errorOf(promise)
  assert.ok(error instanceof PgError, String(error))
  return error
}

async function connectionErrorOf(promise: Promise<unknown>): Promise<ConnectionError> {
  const error = await errorOf(promise)
  assert.ok(error instanceof ConnectionError, String(error))
  return error
}

/** The only value of the only row of the last result. */
async function readValue(connection: Connection, sql: string): Promise<string | null | undefined> {
  const results = await connection.query(sql)
  return results.at(-1)?.rows[0]?.[0]
}

test("logs in with SCRAM and describes the server", async () => {
  assert.match(db.psql("SELECT rolpassword FROM pg_authid WHERE rolname = 'postuisql'"), /^SCRAM/)
  await withConnection(targetWith(), async (connection) => {
    assert.match(connection.server.version, /^18\./)
    assert.equal(Math.floor(connection.server.versionNumber / 10_000), 18)
    assert.equal(
      await readValue(connection, "SHOW server_version_num"),
      String(connection.server.versionNumber),
    )
    assert.equal(connection.server.encrypted, false)
    same(connection.warnings, [])
    assert.equal(connection.transactionState, "idle")
    assert.equal(connection.closed, false)
    assert.equal(await readValue(connection, "SHOW application_name"), "postuisql")
    assert.equal(await readValue(connection, "SHOW client_encoding"), "UTF8")
    await connection.cancel()
  })
})

test("sends the name and the options of the session", async () => {
  const options = { applicationName: "tests é", serverOptions: "-c search_path=audit" }
  await withConnection(
    targetWith(),
    async (connection) => {
      assert.equal(await readValue(connection, "SHOW search_path"), "audit")
      assert.match((await readValue(connection, "SHOW application_name")) ?? "", /^tests/)
    },
    options,
  )
})

test("runs one statement", async () => {
  await withConnection(targetWith(), async (connection) => {
    same(await connection.query("select 1"), [
      {
        fields: [{ name: "?column?", typeOid: 23, typeModifier: -1, tableOid: 0, columnNumber: 0 }],
        rows: [["1"]],
        command: "SELECT 1",
        rowCount: 1,
        notices: [],
      },
    ])
    const [texts] = await connection.query("select null, '', 'é😀'")
    same(texts?.rows, [[null, "", "é😀"]])
  })
})

test("returns one result for each statement, with its notices", async () => {
  await withConnection(targetWith(), async (connection) => {
    const results = await connection.query(`
      CREATE TABLE things (id int PRIMARY KEY, name text);
      INSERT INTO things VALUES (1, 'a'), (2, 'b');
      DO $$ BEGIN RAISE NOTICE 'one' USING HINT = 'two'; RAISE WARNING 'three'; END $$;
      SELECT name FROM things ORDER BY id;
      DELETE FROM things WHERE id > 5;
      SELECT * FROM things WHERE false;`)
    same(
      results.map(({ command, rowCount, fields, rows }) => [
        command,
        rowCount,
        fields.length,
        rows.length,
      ]),
      [
        ["CREATE TABLE", null, 0, 0],
        ["INSERT 0 2", 2, 0, 0],
        ["DO", null, 0, 0],
        ["SELECT 2", 2, 1, 2],
        ["DELETE 0", 0, 0, 0],
        ["SELECT 0", 0, 2, 0],
      ],
    )
    same(results[2]?.notices, [
      { severity: "NOTICE", code: "00000", message: "one", detail: null, hint: "two" },
      { severity: "WARNING", code: "01000", message: "three", detail: null, hint: null },
    ])
    same(results[3]?.rows, [["a"], ["b"]])
    same(results[3]?.notices, [])
  })
})

test("returns one empty result for a text without a statement", async () => {
  await withConnection(targetWith(), async (connection) => {
    const empty: ResultSet = { fields: [], rows: [], command: "", rowCount: null, notices: [] }
    same(await connection.query(""), [empty])
    same(await connection.query(" -- nothing\n;"), [empty])
  })
})

test("an error in the middle stops the rest and leaves the connection usable", async () => {
  await withConnection(targetWith(), async (connection) => {
    const error = await pgErrorOf(
      connection.query("CREATE TABLE half (id int); SELECT nope; CREATE TABLE other (id int)"),
    )
    assert.equal(error.code, "42703")
    assert.equal(error.severity, "ERROR")
    assert.equal(error.message, 'column "nope" does not exist')
    assert.equal(error.position, 36)
    assert.equal(connection.transactionState, "idle")
    assert.equal(
      await readValue(
        connection,
        "SELECT count(*) FROM pg_class WHERE relname IN ('half', 'other')",
      ),
      "0",
    )
  })
})

test("an error has every field the server gives", async () => {
  await withConnection(targetWith(), async (connection) => {
    const error = await pgErrorOf(
      connection.query("INSERT INTO products SELECT p.* FROM products p LIMIT 0; SELECT 1/0"),
    )
    assert.equal(error.code, "428C9")
    assert.ok(error.detail !== null && error.hint === null)

    const duplicate = await pgErrorOf(
      connection.query(
        "CREATE TABLE u (id int CONSTRAINT u_key UNIQUE); INSERT INTO u VALUES (1), (1)",
      ),
    )
    same(
      [duplicate.code, duplicate.schema, duplicate.table, duplicate.constraint, duplicate.detail],
      ["23505", "public", "u", "u_key", "Key (id)=(1) already exists."],
    )
    same([duplicate.file, duplicate.routine], ["nbtinsert.c", "_bt_check_unique"])
    assert.ok((duplicate.line ?? 0) > 0)

    const inside = await pgErrorOf(connection.query("DO $$ BEGIN PERFORM nope; END $$"))
    assert.equal(inside.internalQuery, "SELECT nope")
    assert.equal(inside.internalPosition, 8)
    assert.match(inside.where ?? "", /^PL\/pgSQL function/)
  })
})

test("follows the state of the transaction", async () => {
  await withConnection(targetWith(), async (connection) => {
    const states: TransactionState[] = [connection.transactionState]
    await connection.query("BEGIN")
    states.push(connection.transactionState)
    await pgErrorOf(connection.query("SELECT nope"))
    states.push(connection.transactionState)
    assert.equal((await pgErrorOf(connection.query("SELECT 1"))).code, "25P02")
    await connection.query("ROLLBACK")
    states.push(connection.transactionState)
    same(states, ["idle", "in-transaction", "failed", "idle"])
  })
})

test("refuses COPY with the client in both directions and stays usable", async () => {
  await withConnection(targetWith(), async (connection) => {
    for (const sql of [
      "COPY public.orders TO STDOUT",
      "COPY public.customers TO STDOUT (FORMAT binary)",
      "COPY public.newsletter_signups FROM STDIN",
      "SELECT 1; COPY public.newsletter_signups FROM STDIN; SELECT 2",
    ]) {
      const error = await errorOf(connection.query(sql))
      assert.ok(error instanceof RefusedError, `${sql}: ${error}`)
      assert.equal(error.message, "COPY to or from the client is not supported yet.")
      assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
    }
    assert.equal(await readValue(connection, "SELECT count(*) FROM newsletter_signups"), "100")
    const error = await errorOf(connection.query("COPY orders TO STDOUT; CREATE TABLE after ()"))
    assert.match(String(error), /not supported yet\. The statements after it did run\.$/)
    assert.equal(await readValue(connection, "SELECT to_regclass('after')"), "after")
  })
})

test("reads a result much larger than one chunk", async () => {
  await withConnection(targetWith(), async (connection) => {
    const [result] = await connection.query(
      "SELECT i, repeat('é', i % 50) FROM generate_series(1, 100000) i",
    )
    assert.equal(result?.rowCount, 100_000)
    assert.equal(result.rows.length, 100_000)
    same(result.rows[99_998], ["99999", "é".repeat(49)])
  })
})

test("runs one call at a time, in order, and skips a call cancelled while it waits", async () => {
  await withConnection(targetWith(), async (connection) => {
    const abort = new AbortController()
    const first = connection.query("CREATE TEMP TABLE line (n int); SELECT pg_sleep(0.1)")
    const second = errorOf(
      connection.query("INSERT INTO line VALUES (2)", { signal: abort.signal }),
    )
    const third = connection.query("INSERT INTO line VALUES (3); SELECT n FROM line")
    abort.abort()
    const error = await second
    assert.ok(error instanceof PgError && error.code === "57014", String(error))
    await first
    same((await third)[1]?.rows, [["3"]])
  })
})

test("a wrong password gives the error of the server", async () => {
  const error = await pgErrorOf(connect(targetWith(), "wrong"))
  assert.equal(error.code, "28P01")
  assert.equal(error.severity, "FATAL")
  assert.equal(error.message, 'password authentication failed for user "postuisql"')
})

test("a missing password can be told apart, and a missing database is named", async () => {
  assert.equal((await connectionErrorOf(connect(targetWith(), null))).problem, "password-missing")
  const error = await pgErrorOf(connect(targetWith({ database: "no_such_db" }), "postuisql"))
  assert.equal(error.code, "3D000")
  assert.equal(error.message, 'database "no_such_db" does not exist')
})

test("a read-only target cannot write, whatever its options say", async () => {
  await withConnection(
    targetWith({ readOnly: true }),
    async (connection) => {
      const error = await pgErrorOf(connection.query("DELETE FROM newsletter_signups"))
      assert.equal(error.code, "25006")
    },
    { serverOptions: "-c default_transaction_read_only=off" },
  )
})

test("notices that the server closed the connection, busy or idle", async () => {
  for (const busy of [true, false]) {
    const connection = await connect(targetWith(), "postuisql")
    const pid = await readValue(connection, "SELECT pg_backend_pid()")
    const running = busy ? connectionErrorOf(connection.query("SELECT pg_sleep(60)")) : null
    db.psql(`SELECT pg_terminate_backend(${pid}, 5000)`)
    const error = (await running) ?? (await connectionErrorOf(connection.query("SELECT 1")))
    assert.equal(error.problem, "lost")
    assert.equal(
      error.message,
      "The connection to the server was lost: terminating connection due to administrator command. Connect again.",
    )
    assert.equal(connection.closed, true)
    await connection.close()
  }
})

test("close ends the session and rejects what is not finished", async () => {
  const connection = await connect(targetWith(), "postuisql")
  const pid = await readValue(connection, "SELECT pg_backend_pid()")
  await connection.close()
  assert.equal(connection.closed, true)
  assert.equal(db.psql(`SELECT count(*) FROM pg_stat_activity WHERE pid = ${pid}`), "0")
  assert.equal((await connectionErrorOf(connection.query("SELECT 1"))).problem, "closed")
  await connection.close()

  const other = await connect(targetWith(), "postuisql")
  const running = connectionErrorOf(other.query("SELECT pg_sleep(2)"))
  const waiting = connectionErrorOf(other.query("SELECT 1"))
  await other.close()
  assert.equal((await running).problem, "closed")
  assert.equal((await waiting).problem, "closed")
})

const { port: plainPort } = targetWith()

test("sslmode require and prefer encrypt, whatever the certificate", async () => {
  const port = await listenWithTls(plainPort, "self-signed")
  for (const sslMode of ["require", "prefer"] satisfies SslMode[]) {
    await withConnection(targetWith({ host: "localhost", port, sslMode }), async (connection) => {
      assert.equal(connection.server.encrypted, true)
      const [result] = await connection.query("SELECT repeat('x', 100000)")
      assert.equal(result?.rows[0]?.[0]?.length, 100_000)
    })
  }
})

test("sslmode disable does not encrypt, and require refuses a server that cannot", async () => {
  await withConnection(targetWith({ sslMode: "disable" }), async (connection) => {
    assert.equal(connection.server.encrypted, false)
  })
  for (const sslMode of ["require", "verify-ca", "verify-full"] satisfies SslMode[]) {
    const error = await connectionErrorOf(connect(targetWith({ sslMode }), "postuisql"))
    assert.equal(error.problem, "tls")
    assert.match(error.message, /does not offer encryption/)
  }
})

test("a certificate that is not trusted is refused when it is checked", async () => {
  const port = await listenWithTls(plainPort, "self-signed")
  const attempts: [SslMode, string | null][] = [
    ["verify-full", null],
    ["verify-full", "system"],
    ["verify-full", certificate("ca")],
    ["verify-ca", null],
    ["verify-ca", certificate("ca")],
    // As with libpq, naming authorities makes `require` check them.
    ["require", certificate("ca")],
  ]
  for (const [sslMode, sslRootCert] of attempts) {
    const target = targetWith({ host: "localhost", port, sslMode, sslRootCert })
    const error = await connectionErrorOf(connect(target, "postuisql"))
    assert.equal(error.problem, "tls", `${sslMode} ${sslRootCert}`)
    assert.match(error.message, /not signed by an authority you trust/)
  }
})

test("a trusted certificate is accepted for its own host only", async () => {
  const port = await listenWithTls(plainPort)
  const sslRootCert = certificate("ca")
  for (const [host, sslMode] of [
    ["localhost", "verify-full"],
    ["localhost", "verify-ca"],
    ["127.0.0.1", "verify-ca"],
    ["127.0.0.1", "require"],
  ] satisfies [string, SslMode][]) {
    await withConnection(targetWith({ host, port, sslMode, sslRootCert }), async (connection) => {
      assert.equal(connection.server.encrypted, true)
    })
  }
  const target = targetWith({ host: "127.0.0.1", port, sslMode: "verify-full", sslRootCert })
  const error = await connectionErrorOf(connect(target, "postuisql"))
  assert.equal(error.problem, "tls")
  assert.match(error.message, /made for another host/)
})
