// Plans that change a table on two versions of MySQL and two of MariaDB, where each statement stays as
// soon as it has run.
import assert from "node:assert/strict"
import { test } from "node:test"
import { type Subject, withSubject } from "../../../test/engines/mysql/subject.ts"
import { errorOf, readValue, same } from "../../../test/helpers/connection.ts"
import { onEach, useLoginServers } from "../../../test/helpers/login-servers.ts"
import {
  type Connection,
  ConnectionError,
  type DataService,
  isCancelled,
  type PlannedStatement,
  RefusedError,
  type StructureFailure,
  type StructurePlan,
} from "../../core/index.ts"
import { createDataService as createMariadbData } from "../mariadb/data.ts"
import { createDataService as createMysqlData } from "./data.ts"

const servers = useLoginServers((server) => {
  server.run("CREATE DATABASE shop")
})

/** Gives a table of two rows to a test, on each server. */
const onServers = (use: (subject: Subject) => Promise<void>) => {
  assert.ok(servers.length > 1)
  return onEach(servers, (server) =>
    withSubject(server, async (subject) => {
      await subject.connection.query(`
        DROP TABLE IF EXISTS notes;
        CREATE TABLE notes (id INT PRIMARY KEY, size INT);
        INSERT INTO notes VALUES (1, 1), (2, -2);
        SET SESSION lock_wait_timeout = 77;
      `)
      await use(subject)
    }),
  )
}

function dataOf({ server, catalog }: Subject): DataService {
  return server.version.isMariaDb ? createMariadbData(catalog) : createMysqlData(catalog)
}

const change = (sql: string): PlannedStatement => ({ sql, changes: true })

function planOf(
  statements: readonly PlannedStatement[],
  unchanged: StructurePlan["unchanged"] = null,
): StructurePlan {
  return {
    before: ["SET SESSION lock_wait_timeout = 5"],
    statements,
    check: null,
    after: ["SET SESSION lock_wait_timeout = 77"],
    transaction: false,
    unchanged,
    losses: [],
    warnings: [],
  }
}

/** Runs a plan that must fail, and checks that the session is as it was. */
async function failureOf(subject: Subject, plan: StructurePlan): Promise<StructureFailure> {
  const result = await dataOf(subject).changeStructure(subject.connection, plan)
  if (result.ok) {
    throw new Error("The table was changed.")
  }
  await checkSession(subject.connection)
  return result
}

async function checkSession(connection: Connection): Promise<void> {
  assert.equal(connection.transactionState, "idle")
  assert.equal(await readValue(connection, "SELECT @@SESSION.lock_wait_timeout"), "77")
}

/** Waits until a session waits for a table that another one reads. */
async function waitsForTable(observer: Connection, id: string): Promise<void> {
  const sql = `SELECT COUNT(*) FROM information_schema.processlist WHERE id = ${id} AND state LIKE 'Waiting for table metadata lock%'`
  while ((await readValue(observer, sql)) !== "1") {
    // Each turn is a question to the server.
  }
}

async function columnsOf(connection: Connection): Promise<string> {
  const { rows } = await connection.execute("SHOW COLUMNS FROM notes", [])
  return rows.map(([name]) => name ?? "").join(" ")
}

test("a plan says how many statements stay when one fails", async () => {
  await onServers(async (subject) => {
    const plan = planOf([
      change("ALTER TABLE notes ADD COLUMN label TEXT"),
      change("ALTER TABLE notes ADD COLUMN size INT"),
      change("ALTER TABLE notes ADD COLUMN never INT"),
    ])
    const { statement, kept, message, error } = await failureOf(subject, plan)
    same([statement, kept], [1, 1])
    assert.equal(
      message,
      "Duplicate column name 'size'. 1 statement of 3 had run, and what it changed stays.",
    )
    assert.ok(error !== null)
    assert.equal(await columnsOf(subject.connection), "id size label")

    const alone = await failureOf(
      subject,
      planOf([change("ALTER TABLE notes ADD COLUMN other INT, ADD COLUMN size INT")]),
    )
    assert.equal(alone.kept, 0)
    assert.equal(alone.message, "Duplicate column name 'size'. Nothing was changed.")
    assert.equal(await columnsOf(subject.connection), "id size label")
  })
})

test("a plan runs while the definition is the one that was read", async () => {
  await onServers(async (subject) => {
    const { connection } = subject
    const sql = "SHOW CREATE TABLE notes"
    const text = (await connection.execute(sql, [])).rows[0]?.[1] ?? ""
    assert.match(text, /^CREATE TABLE/)
    const plan = planOf([change("ALTER TABLE notes ADD COLUMN label TEXT")], { sql, text })
    const result = await dataOf(subject).changeStructure(connection, plan)
    assert.ok(result.ok)
    await checkSession(connection)
    assert.equal(await columnsOf(connection), "id size label")

    // The same plan, made before the column was there.
    const { kept, message } = await failureOf(subject, plan)
    assert.equal(kept, 0)
    assert.match(message, /^The table was changed by someone else since it was read\./)
    assert.equal(await columnsOf(connection), "id size label")
  })
})

test("a cancel stops the statement, and the settings are put back", async () => {
  await onServers(async (subject) => {
    const { connection, server } = subject
    const id = (await readValue(connection, "SELECT CONNECTION_ID()")) ?? ""
    const controller = new AbortController()
    const { signal } = controller
    // It waits for the table, which another session reads in a transaction.
    await withSubject(server, async (other) => {
      await other.connection.query("START TRANSACTION; SELECT * FROM notes")
      const plan: StructurePlan = {
        ...planOf([change("ALTER TABLE notes ADD COLUMN label TEXT")]),
        before: ["SET SESSION lock_wait_timeout = 600"],
      }
      const changing = errorOf(dataOf(subject).changeStructure(connection, plan, { signal }))
      await waitsForTable(other.connection, id)
      controller.abort()
      assert.ok(isCancelled(await changing))
      await other.connection.query("ROLLBACK")
    })
    await checkSession(connection)
    assert.equal(await columnsOf(connection), "id size")
  })
})

test("a connection lost during a statement says that the table may have been changed", async () => {
  await onServers(async (subject) => {
    const { connection, server } = subject
    const id = (await readValue(connection, "SELECT CONNECTION_ID()")) ?? ""
    await withSubject(server, async (other) => {
      await other.connection.query("START TRANSACTION; SELECT * FROM notes")
      const plan = planOf([change("ALTER TABLE notes ADD COLUMN label TEXT")])
      const changing = errorOf(
        dataOf(subject).changeStructure(connection, {
          ...plan,
          before: ["SET SESSION lock_wait_timeout = 600"],
        }),
      )
      await waitsForTable(other.connection, id)
      await other.connection.query(`KILL ${id}`)
      const error = await changing
      assert.ok(error instanceof ConnectionError, String(error))
      assert.match(error.message, /The table may have been changed: read its structure again/)
      await other.connection.query("ROLLBACK")
    })
  })
})

test("nothing is changed on a read-only connection, nor in a transaction of the user", async () => {
  await onServers(async (subject) => {
    const { connection, server } = subject
    const plan = planOf([change("DROP TABLE notes")])
    await withSubject(
      server,
      async (reader) => {
        const error = await errorOf(dataOf(reader).changeStructure(reader.connection, plan))
        assert.ok(error instanceof RefusedError)
        assert.equal(error.message, "This profile is read-only. Nothing was changed.")
      },
      true,
    )
    await connection.query("START TRANSACTION; DELETE FROM notes WHERE id = 1")
    const error = await errorOf(dataOf(subject).changeStructure(connection, plan))
    assert.ok(error instanceof RefusedError)
    assert.match(error.message, /^A transaction is open\. Run COMMIT or ROLLBACK/)
    // It was not committed, as a change of structure would do.
    assert.equal(connection.transactionState, "in-transaction")
    await connection.query("ROLLBACK")
    assert.equal(await readValue(connection, "SELECT COUNT(*) FROM notes"), "2")
  })
})
