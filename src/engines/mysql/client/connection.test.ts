// What a right server rarely does, against one that does it on purpose.
import assert from "node:assert/strict"
import { after, test } from "node:test"
import {
  donePacket,
  errorPacket,
  okPacket,
  startFakeMysql,
  textAnswer,
} from "../../../../test/helpers/fake-mysql.ts"
import { type Connection, ConnectionError, isCancelled } from "../../../core/index.ts"
import { mysqlDialect } from "../dialect.ts"
import { openConnection } from "./connection.ts"

type Answer = (sql: string, client: number) => Promise<readonly Buffer[]>

const stops: (() => void)[] = []
after(() => {
  for (const stop of stops) {
    stop()
  }
})

/** Connects to a server that answers the statements of the login itself, and the others as told. */
async function connectTo(
  answer: Answer,
  modes = "STRICT_TRANS_TABLES",
): Promise<{ connection: Connection; statements: string[] }> {
  const statements: string[] = []
  const server = await startFakeMysql({
    respond: async (message, client) => {
      const sql = message.subarray(1).toString("utf8")
      if (message[0] !== 3) {
        return message[0] === 0x0e ? [okPacket] : []
      }
      if (sql === "SELECT @@SESSION.sql_mode") {
        return textAnswer(["mode"], [[modes]])
      }
      if (sql.startsWith("SELECT CONCAT_WS")) {
        return textAnswer(["identity"], [["one server"]])
      }
      statements.push(`${client}: ${sql}`)
      return sql.startsWith("SET NAMES") ? [okPacket] : answer(sql, client)
    },
  })
  stops.push(server.stop)
  const connection = await openConnection(
    {
      host: "localhost",
      port: server.port,
      database: "shop",
      user: "ada",
      sslMode: "disable",
      sslRootCert: null,
      readOnly: false,
    },
    "s3cret",
    { dialect: mysqlDialect, allowCleartextPassword: false, statementTimeoutMs: 1500 },
  )
  return { connection, statements }
}

/** A promise, and what settles it. */
function gate(): { readonly opened: Promise<void>; readonly open: () => void } {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { opened, open }
}

const interrupted = errorPacket(1317, "70100", "Query execution was interrupted")

test("the session drops the modes that change how SQL is read, and counts rows now", async () => {
  const { connection, statements } = await connectTo(
    async () => [okPacket],
    "REAL_AS_FLOAT,ANSI_QUOTES,ANSI,STRICT_ALL_TABLES,NO_BACKSLASH_ESCAPES",
  )
  assert.deepEqual(statements, [
    "1: SET NAMES utf8mb4, SESSION sql_mode = 'REAL_AS_FLOAT,STRICT_ALL_TABLES', SESSION information_schema_stats_expiry = 0, SESSION max_execution_time = 1500",
  ])
  await connection.close()
})

test("the next statement waits for a request to stop that is on its way", async () => {
  const held = gate()
  const asked = gate()
  const started = gate()
  const { connection, statements } = await connectTo(async (sql, client) => {
    if (client === 2) {
      asked.open()
      await held.opened
      return [okPacket]
    }
    if (sql === "SELECT 'slow'") {
      started.open()
      // It ends by itself while the request is on its way.
      await asked.opened
    }
    return textAnswer(["a"], [["1"]])
  })
  const slow = connection.query("SELECT 'slow'")
  const next = connection.query("SELECT 'next'")
  await started.opened
  const cancelling = connection.cancel()
  await assert.rejects(slow, isCancelled)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(statements.slice(1), ["1: SELECT 'slow'", "2: KILL QUERY 7"])
  held.open()
  await cancelling
  await next
  assert.equal(statements.at(-1), "1: SELECT 'next'")
  await connection.close()
})

test("a request to stop that the server refuses is told, and the statement goes on", async () => {
  const end = gate()
  const { connection } = await connectTo(async (_sql, client) => {
    if (client === 2) {
      return [errorPacket(1095, "HY000", "You are not owner of thread 7")]
    }
    await end.opened
    return textAnswer(["a"], [["1"]])
  })
  const running = connection.query("SELECT 'slow'", { timeoutMs: 20 })
  await assert.rejects(
    running,
    (error) =>
      error instanceof ConnectionError &&
      /may still be running\. You are not owner of thread 7/.test(error.message),
  )
  end.open()
  await connection.query("SELECT 1")
  await connection.close()
})

test("a call stopped before its turn is never sent, alone or in a transaction", async () => {
  const started = gate()
  const held = gate()
  const { connection, statements } = await connectTo(async (sql) => {
    if (sql === "DELETE FROM first") {
      started.open()
      await held.opened
    }
    return [donePacket(sql === "ROLLBACK" ? 2 : 3, 1)]
  })
  const controller = new AbortController()
  const { signal } = controller
  const transaction = connection.transaction(async (inside) => {
    const first = inside.query("DELETE FROM first")
    const second = inside.query("DELETE FROM second", { signal })
    await Promise.all([first, second])
  })
  const alone = connection.query("DELETE FROM third", { signal })
  const stopped = [transaction, alone].map((call) => assert.rejects(call, isCancelled))
  await started.opened
  controller.abort()
  held.open()
  await Promise.all(stopped)
  await connection.query("DELETE FROM fourth")
  const ran = statements.slice(1).map((statement) => statement.slice(3))
  assert.deepEqual(ran, [
    "START TRANSACTION",
    "DELETE FROM first",
    "ROLLBACK",
    "DELETE FROM fourth",
  ])
  await connection.close()
})

test("a transaction whose COMMIT fails is rolled back, and the rest does not run", async () => {
  const { connection, statements } = await connectTo(async (sql) => {
    if (sql === "COMMIT") {
      return [errorPacket(1180, "HY000", "Got error 5 during COMMIT")]
    }
    return [donePacket(sql === "ROLLBACK" ? 2 : 3, 1)]
  })
  await assert.rejects(
    connection.transaction((transaction) => transaction.query("DELETE FROM t")),
    /during COMMIT/,
  )
  const ran = statements.slice(1).map((statement) => statement.slice(3))
  assert.deepEqual(ran, ["START TRANSACTION", "DELETE FROM t", "COMMIT", "ROLLBACK"])
  await connection.close()
})

test("a rollback that is stopped in place of a statement is sent again", async () => {
  let rollbacks = 0
  const { connection } = await connectTo(async (sql) => {
    if (sql === "ROLLBACK") {
      rollbacks += 1
      return rollbacks === 1 ? [interrupted] : [donePacket(2)]
    }
    return [donePacket(3)]
  })
  await assert.rejects(
    connection.transaction(async () => {
      throw new Error("mine")
    }),
    /mine/,
  )
  assert.equal(rollbacks, 2)
  assert.equal(connection.transactionState, "idle")
  await connection.close()
})

test("a write is not told as stopped when only its warnings were", async () => {
  const { connection } = await connectTo(async (sql) =>
    sql === "SHOW WARNINGS" ? [interrupted] : [donePacket(2, 3, 1)],
  )
  const [result] = await connection.query("DELETE FROM t")
  assert.deepEqual([result?.command, result?.notices.length], ["DELETE 3", 0])
  await connection.close()
})
