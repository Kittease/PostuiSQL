// What a read-only session sends, and what it does when the server does not hold what it promises. The
// attempts to write on real servers are in `read-only.int.test.ts`.
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { errorOf } from "../../../../test/helpers/connection.ts"
import {
  donePacket,
  errorPacket,
  okPacket,
  startFakeMysql,
  textAnswer,
} from "../../../../test/helpers/fake-mysql.ts"
import { type Connection, isCancelled, RefusedError } from "../../../core/index.ts"
import { mysqlDialect } from "../dialect.ts"
import { openConnection } from "./connection.ts"

/** What the server answers to a statement, or null to answer as a right one does. */
type Answer = (sql: string) => readonly Buffer[] | null

const stops: (() => void)[] = []
after(() => {
  for (const stop of stops) {
    stop()
  }
})

const inTransaction = 1
const refusedInside = errorPacket(1399, "XAE07", "XAER_RMFAIL: in the  ACTIVE state")
const unknownId = errorPacket(1397, "XAE04", "XAER_NOTA: Unknown XID")
const interrupted = errorPacket(1317, "70100", "Query execution was interrupted")

/** A connection to a read-only target, with the statements that the server received. */
interface Opened {
  readonly connecting: Promise<Connection>
  readonly statements: string[]
}

async function connectTo(answer: Answer): Promise<Opened> {
  const statements: string[] = []
  const server = await startFakeMysql({
    respond: async (message) => {
      const sql = message.subarray(1).toString("utf8")
      if (message[0] !== 3) {
        return message[0] === 0x0e ? [donePacket(0)] : []
      }
      statements.push(sql)
      const given = answer(sql)
      if (given !== null) {
        return given
      }
      if (sql.startsWith("XA START")) {
        return [donePacket(inTransaction)]
      }
      if (sql === "COMMIT") {
        return [refusedInside]
      }
      return /^(?:SET|XA)/.test(sql) ? [okPacket] : textAnswer(["a"], [["1"]], inTransaction)
    },
  })
  stops.push(server.stop)
  const target = {
    host: "localhost",
    port: server.port,
    database: "shop",
    user: "ada",
    sslMode: "disable" as const,
    sslRootCert: null,
    readOnly: true,
  }
  const connecting = openConnection(target, "s3cret", {
    dialect: mysqlDialect,
    allowCleartextPassword: false,
  })
  return { connecting, statements }
}

/** What was sent since the last call, with the ids numbered in the order in which they came. */
function take(statements: string[], ids: string[]): string[] {
  return statements.splice(0).map((sql) =>
    sql
      .replace(/'([0-9a-f]{32})'/, (_, id: string) => {
        if (!ids.includes(id)) {
          ids.push(id)
        }
        return `#${ids.indexOf(id) + 1}`
      })
      .replace(/^SET @@session\.transaction_read_only = 1, .*/, "settings"),
  )
}

test("each statement has a transaction of its own, whose id is used once", async () => {
  const { connecting, statements } = await connectTo(() => null)
  const connection = await connecting
  const ids: string[] = []
  const login = take(statements, ids)
  assert.deepEqual(login.slice(2, -1), [
    "settings",
    "XA START #1",
    "COMMIT",
    "XA END #1",
    "XA ROLLBACK #1",
  ])
  await connection.query("SELECT 1; SELECT 2")
  assert.deepEqual(take(statements, ids), [
    ...["settings", "XA START #2", "SELECT 1", "XA END #2", "XA ROLLBACK #2"],
    ...["settings", "XA START #3", "SELECT 2", "XA END #3", "XA ROLLBACK #3"],
  ])
  await connection.query("BEGIN; SELECT 1; COMMIT; COMMIT")
  assert.deepEqual(take(statements, ids), [
    ...["settings", "XA START #4", "settings", "SELECT 1", "XA END #4", "XA ROLLBACK #4"],
  ])
  await connection.transaction((transaction) => transaction.query("SELECT 1"))
  assert.deepEqual(take(statements, ids), [
    ...["settings", "XA START #5", "settings", "SELECT 1", "XA END #5", "XA ROLLBACK #5"],
  ])
  await connection.close()
})

test("the settings are those that keep the session from writing, and its texts readable", async () => {
  const { connecting, statements } = await connectTo(() => null)
  const connection = await connecting
  const settings = statements.find((sql) => sql.startsWith("SET @@session")) ?? ""
  assert.match(settings, /^SET @@session\.transaction_read_only = 1, /)
  assert.match(settings, /@@session\.character_set_client = utf8mb4/)
  for (const mode of ["ANSI_QUOTES", "NO_BACKSLASH_ESCAPES", "ORACLE"]) {
    assert.ok(settings.includes(`'${mode}', '')`), mode)
  }
  await connection.close()
})

test("a server without XA transactions opens no read-only profile", async () => {
  const quoted = (sql: string) => [errorPacket(1064, "42000", `You have an error near '${sql}'`)]
  const servers: [string, Answer][] = [
    ["no XA", (sql) => (sql.startsWith("XA") ? quoted(sql) : null)],
    ["a proxy that ignores it", (sql) => (/^(?:XA|COMMIT)/.test(sql) ? [okPacket] : null)],
    ["no such setting", (sql) => (sql.startsWith("SET @@session") ? quoted(sql) : null)],
  ]
  for (const [name, answer] of servers) {
    const { connecting } = await connectTo(answer)
    const error = await errorOf(connecting)
    assert.ok(error instanceof RefusedError, name)
    assert.match(error.message, /^This server cannot promise .* Set read_only = false/, name)
    assert.doesNotMatch(error.message, /[0-9a-f]{32}/, name)
  }
})

test("no error shows an id, even when the server quotes it", async () => {
  let fails = ""
  const { connecting } = await connectTo((sql) =>
    fails !== "" && sql.startsWith(fails) ? [errorPacket(1400, "XAE09", `No: ${sql}`)] : null,
  )
  const connection = await connecting
  for (const [command, expected] of [
    ["XA START", /did not open the transaction .* \(error 1400\), so the statement did not run/],
    ["XA ROLLBACK", /did not end the transaction .* The session is closed/],
  ] as const) {
    fails = command
    const error = await errorOf(connection.query("SELECT 1"))
    fails = ""
    assert.ok(error instanceof RefusedError, String(error))
    assert.match(error.message, expected)
    assert.doesNotMatch(error.message, /[0-9a-f]{32}/)
    // The next one works, on another session when the first could not be trusted.
    await connection.query("SELECT 1")
  }
  await connection.close()
})

test("a statement that ended our transaction is told, and its session is not used again", async () => {
  let isStolen = false
  const { connecting, statements } = await connectTo((sql) => {
    if (sql.startsWith("CALL")) {
      isStolen = true
      return [sql.includes("fails") ? errorPacket(1644, "45000", "No.") : donePacket(0)]
    }
    return isStolen && /^XA (?:END|ROLLBACK)/.test(sql) ? [unknownId] : null
  })
  const connection = await connecting
  for (const before of ["", "BEGIN; "]) {
    isStolen = false
    const error = await errorOf(connection.query(`${before}CALL steals(); SELECT 'after'`))
    assert.ok(error instanceof RefusedError, String(error))
    assert.match(error.message, /may have changed data\. Check what it did/)
    assert.equal(connection.transactionState, "idle")
    assert.ok(!statements.includes("SELECT 'after'"))
    isStolen = false
    const logins = statements.filter((sql) => sql.startsWith("SET NAMES")).length
    await connection.query("SELECT 1")
    assert.equal(statements.filter((sql) => sql.startsWith("SET NAMES")).length, logins + 1)
  }
  // Its own error would hide what it did before.
  for (const send of [
    () => connection.query("CALL fails()"),
    () => connection.openPortal("CALL fails()", []),
  ]) {
    await assert.rejects(send(), /may have changed data/)
    isStolen = false
    await connection.query("SELECT 1")
  }
  await connection.close()
})

test("a transaction that the server rolled back is told, and the next one opens", async () => {
  const { connecting } = await connectTo((sql) =>
    sql === "SELECT 'deadlock'" ? [errorPacket(1213, "40001", "Deadlock found")] : null,
  )
  const connection = await connecting
  await connection.query("BEGIN")
  // The fake server then says that no transaction is open, as after a deadlock.
  await assert.rejects(connection.query("SELECT 'deadlock'"), /Deadlock/)
  await assert.rejects(connection.query("SELECT 1"), /rolled back the transaction\. Start another/)
  assert.equal(connection.transactionState, "idle")
  await connection.query("BEGIN; SELECT 1; COMMIT")
  await connection.close()
})

test("the end of a transaction that is stopped in place of a statement is sent again", async () => {
  let left = 0
  const { connecting, statements } = await connectTo((sql) => {
    if (/^XA (?:END|ROLLBACK)/.test(sql) && left > 0) {
      left -= 1
      return [interrupted]
    }
    return null
  })
  const connection = await connecting
  statements.length = 0
  left = 3
  await connection.query("SELECT 1")
  const ends = statements.filter((sql) => sql.startsWith("XA END")).length
  assert.deepEqual([ends, statements.length], [4, 8])
  // One that is always stopped does not go on for ever.
  left = 1000
  assert.ok(!isCancelled(await errorOf(connection.query("SELECT 1"))))
  left = 0
  await connection.query("SELECT 1")
  await connection.close()
})
