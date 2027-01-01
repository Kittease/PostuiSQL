// Plans that change a table of a real file, through the service that the app calls. It also runs as a
// native executable: see test/engines/sqlite/native.test.ts.
import assert from "node:assert/strict"
import { test } from "node:test"
import { errorOf, readValue } from "../../../test/helpers/connection.ts"
import { openFile, pause, same, slowQuery, withFile } from "../../../test/helpers/sqlite.ts"
import "../../../test/helpers/whole-runtime.ts"
import type { Connection } from "../../core/connection.ts"
import { ConnectionError, isCancelled, RefusedError } from "../../core/errors.ts"
import type {
  ExpectedText,
  PlannedStatement,
  StructureFailure,
  StructurePlan,
} from "../../core/structure.ts"
import { createCatalogService } from "./catalog.ts"
import { createDataService } from "./data.ts"
import { runningOwners } from "./owner-process.ts"

const data = createDataService(createCatalogService())

const setup = `
  CREATE TABLE parents (id INTEGER PRIMARY KEY);
  CREATE TABLE notes (id INTEGER PRIMARY KEY, parent INT);
  INSERT INTO parents VALUES (1), (2);
  INSERT INTO notes VALUES (1, 1), (2, 8), (3, 2);
`

const change = (sql: string): PlannedStatement => ({ sql, changes: true })

/** A plan of SQLite: the foreign keys are off while it runs. */
function planOf(
  statements: readonly PlannedStatement[],
  check: string | null = null,
  unchanged: ExpectedText | null = null,
): StructurePlan {
  return {
    before: ["PRAGMA foreign_keys = OFF"],
    statements,
    check,
    after: ["PRAGMA foreign_keys = ON"],
    transaction: true,
    unchanged,
    losses: [],
    warnings: [],
  }
}

/** Runs a plan that must fail, and checks that the session is as it was. */
async function failureOf(connection: Connection, plan: StructurePlan): Promise<StructureFailure> {
  const result = await data.changeStructure(connection, plan)
  if (result.ok) {
    throw new Error("The table was changed.")
  }
  await checkSession(connection)
  return result
}

async function checkSession(connection: Connection): Promise<void> {
  assert.equal(connection.transactionState, "idle")
  assert.equal(await readValue(connection, "PRAGMA foreign_keys"), "1")
}

/** Waits until the transaction of a plan is open. */
async function begun(connection: Connection): Promise<void> {
  while (connection.transactionState === "idle") {
    await pause(5)
  }
}

/** Everything that the file has, as SQL. */
async function schemaOf(connection: Connection): Promise<string> {
  const sql = "SELECT group_concat(sql, '; ') FROM (SELECT sql FROM sqlite_schema ORDER BY name)"
  return (await readValue(connection, sql)) ?? ""
}

test("a plan that fails at its second statement leaves nothing", async () => {
  await withFile(setup, async (connection) => {
    const before = await schemaOf(connection)
    const { statement, kept, message, error } = await failureOf(
      connection,
      planOf([
        change("CREATE INDEX notes_parent ON notes (parent)"),
        change("ALTER TABLE notes ADD COLUMN id INT"),
      ]),
    )
    same([statement, kept], [1, 0])
    assert.equal(message, "duplicate column name: id. Nothing was changed.")
    assert.ok(error !== null)
    assert.equal(await schemaOf(connection), before)
  })
})

test("a plan that works is saved in the file, and its settings are put back", async () => {
  await withFile(setup, async (connection, file) => {
    const text = (await readValue(
      connection,
      "SELECT sql FROM sqlite_schema WHERE name = 'notes'",
    )) as string
    const result = await data.changeStructure(
      connection,
      planOf(
        [change("ALTER TABLE notes ADD COLUMN label TEXT DEFAULT 'a;b'")],
        "PRAGMA main.foreign_key_check(notes)",
        { sql: "SELECT sql FROM sqlite_schema WHERE name = 'notes'", text },
      ),
    )
    assert.ok(result.ok)
    assert.equal(result.warning, null)
    await checkSession(connection)
    const other = await openFile(file)
    try {
      assert.match(await schemaOf(other), /label TEXT DEFAULT 'a;b'/)
    } finally {
      await other.close()
    }
  })
})

test("the new rows that break a foreign key undo the plan, and are counted", async () => {
  await withFile(setup, async (connection) => {
    const before = await schemaOf(connection)
    const plan = planOf(
      [
        change("CREATE TABLE made (id INTEGER PRIMARY KEY, parent INT REFERENCES parents)"),
        change("INSERT INTO made SELECT id, parent + 1 FROM notes"),
      ],
      "PRAGMA main.foreign_key_check",
    )
    const { message, statement, kept } = await failureOf(connection, plan)
    assert.equal(message, "2 rows break a constraint. Nothing was changed.")
    same([statement, kept], [null, 0])
    assert.equal(await schemaOf(connection), before)
  })
})

test("nothing runs when another program changed the table", async () => {
  await withFile(setup, async (connection, file) => {
    const sql = "SELECT sql FROM sqlite_schema WHERE name = 'notes'"
    const text = (await readValue(connection, sql)) ?? ""
    const other = await openFile(file)
    await other.query("ALTER TABLE notes ADD COLUMN theirs INT")
    await other.close()
    const before = await schemaOf(connection)
    const plan = planOf([change("ALTER TABLE notes ADD COLUMN ours INT")], null, { sql, text })
    const { message, kept } = await failureOf(connection, plan)
    assert.match(message, /^The table was changed by someone else since it was read\./)
    assert.equal(kept, 0)
    assert.equal(await schemaOf(connection), before)
  })
})

test("a cancel and a process that stops leave the file as it was", async () => {
  await withFile(setup, async (connection) => {
    const before = await schemaOf(connection)
    const slow = planOf([
      change("CREATE INDEX notes_parent ON notes (parent)"),
      change(`CREATE TABLE made AS ${slowQuery}`),
    ])
    const controller = new AbortController()
    const { signal } = controller
    const cancelled = errorOf(data.changeStructure(connection, slow, { signal }))
    await begun(connection)
    controller.abort()
    assert.ok(isCancelled(await cancelled))
    await checkSession(connection)
    assert.equal(await schemaOf(connection), before)

    const lost = errorOf(data.changeStructure(connection, slow))
    await begun(connection)
    const [owner] = runningOwners()
    assert.ok(owner !== undefined)
    process.kill(owner, "SIGKILL")
    const error = await lost
    assert.ok(error instanceof ConnectionError)
    // It was before the commit, so what happened is known.
    assert.equal(error.message, "The connection was lost. Nothing was changed.")
    assert.equal(await schemaOf(connection), before)
  })
})

test("nothing is changed on a read-only connection, nor in a transaction of the user", async () => {
  await withFile(setup, async (connection, file) => {
    const plan = planOf([change("DROP TABLE notes")])
    const reader = await openFile(file, true)
    try {
      const error = await errorOf(data.changeStructure(reader, plan))
      assert.ok(error instanceof RefusedError)
      assert.equal(error.message, "This profile is read-only. Nothing was changed.")
    } finally {
      await reader.close()
    }
    await connection.query("BEGIN; DELETE FROM notes WHERE id = 1")
    const error = await errorOf(data.changeStructure(connection, plan))
    assert.ok(error instanceof RefusedError)
    assert.match(error.message, /^A transaction is open\. Run COMMIT or ROLLBACK/)
    assert.equal(connection.transactionState, "in-transaction")
    assert.equal(await readValue(connection, "SELECT count(*) FROM notes"), "2")
    await connection.query("ROLLBACK")
  })
})
