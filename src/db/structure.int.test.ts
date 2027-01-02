// Runs plans that change a table on a real server. `test/connection-native.int.test.ts` compiles this
// file and runs it again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionErrorOf,
  connectionsTo,
  errorOf,
  readValue,
  same,
} from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import type { Connection } from "../core/connection.ts"
import { isCancelled, RefusedError } from "../core/errors.ts"
import type { PlannedStatement, StructureFailure, StructurePlan } from "../core/structure.ts"
import { createCatalogService } from "../engines/postgresql/catalog.ts"
import { createDataService } from "../engines/postgresql/data.ts"

const db = createTestDatabase()
db.psql(`
  CREATE TABLE notes (id int PRIMARY KEY, size int);
  INSERT INTO notes VALUES (1, 1), (2, -2), (3, -3);
  CREATE TABLE fatal (id int PRIMARY KEY);
  INSERT INTO fatal VALUES (1);
  CREATE FUNCTION hang_up() RETURNS trigger LANGUAGE plpgsql
    AS 'BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN NULL; END';
  CREATE CONSTRAINT TRIGGER hang_up AFTER INSERT ON fatal DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION hang_up()`)
const { targetWith, withConnection } = connectionsTo(db)
const data = createDataService(createCatalogService())

const change = (sql: string): PlannedStatement => ({ sql, changes: true })

/** A plan of PostgreSQL. Its settings show that they are put back. */
function planOf(
  statements: readonly PlannedStatement[],
  check: string | null = null,
  transaction = true,
): StructurePlan {
  return {
    before: ["SET application_name = 'changing'"],
    statements: [{ sql: "SET LOCAL lock_timeout = '5s'", changes: false }, ...statements],
    check,
    after: ["SET application_name = 'done'"],
    transaction,
    unchanged: null,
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
  assert.equal(await readValue(connection, "SHOW application_name"), "done")
}

/** The columns of a table, and its indexes. */
const partsOf = (table: string) =>
  db.psql(`
    SELECT string_agg(attname, ' ' ORDER BY attnum) FROM pg_attribute
    WHERE attrelid = '${table}'::regclass AND attnum > 0 AND NOT attisdropped;
    SELECT string_agg(indexrelid::regclass::text, ' ' ORDER BY indexrelid) FROM pg_index
    WHERE indrelid = '${table}'::regclass`)

test("a plan that fails at its second statement leaves nothing", async () => {
  await withConnection(targetWith(), async (connection) => {
    const before = partsOf("notes")
    const { statement, kept, message, error } = await failureOf(
      connection,
      planOf([
        change("CREATE INDEX notes_size ON notes (size)"),
        change("ALTER TABLE notes ADD COLUMN id int"),
      ]),
    )
    same([statement, kept], [2, 0])
    assert.equal(error?.code, "42701")
    assert.equal(message, 'column "id" of relation "notes" already exists. Nothing was changed.')
    assert.equal(partsOf("notes"), before)
  })
})

test("a plan that works is there for everybody, and its settings are put back", async () => {
  await withConnection(targetWith(), async (connection) => {
    db.psql("CREATE TABLE made (id int PRIMARY KEY)")
    const result = await data.changeStructure(
      connection,
      planOf([
        change("ALTER TABLE made ADD COLUMN label text DEFAULT 'a;b'"),
        change("CREATE INDEX made_label ON made (label)"),
      ]),
    )
    assert.ok(result.ok)
    assert.equal(result.warning, null)
    assert.equal(partsOf("made"), "id label\nmade_pkey made_label")
    await checkSession(connection)
  })
})

test("a text with two statements is refused by the server", async () => {
  await withConnection(targetWith(), async (connection) => {
    const plan = planOf(
      [change("ALTER TABLE notes ADD COLUMN extra int; DROP TABLE notes")],
      null,
      false,
    )
    const before = partsOf("notes")
    const { kept, error } = await failureOf(connection, plan)
    same([kept, error?.code ?? ""], [0, "42601"])
    assert.equal(partsOf("notes"), before)
  })
})

test("a cancel undoes the plan, and its settings are put back", async () => {
  await withConnection(targetWith(), async (connection) => {
    const before = partsOf("notes")
    const controller = new AbortController()
    const plan = planOf([
      change("ALTER TABLE notes ADD COLUMN slow int"),
      change("ALTER TABLE notes ADD CHECK (pg_sleep(600) IS NOT NULL)"),
    ])
    const changing = errorOf(data.changeStructure(connection, plan, { signal: controller.signal }))
    const isSlow =
      "SELECT count(*) FROM pg_stat_activity WHERE wait_event = 'PgSleep' AND datname = current_database()"
    while (db.psql(isSlow) !== "1") {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    controller.abort()
    assert.ok(isCancelled(await changing))
    assert.equal(partsOf("notes"), before)
    await checkSession(connection)
  })
})

test("the new rows of the check undo the plan, and are counted", async () => {
  await withConnection(targetWith(), async (connection) => {
    const before = partsOf("notes")
    const plan = planOf(
      [change("ALTER TABLE notes ADD COLUMN twice int"), change("UPDATE notes SET size = -1")],
      "SELECT id FROM notes WHERE size < 0",
    )
    const { statement, kept, message } = await failureOf(connection, plan)
    same([statement, kept], [null, 0])
    // The rows 2 and 3 were there before.
    assert.equal(message, "1 row breaks a constraint. Nothing was changed.")
    assert.equal(partsOf("notes"), before)
  })
})

test("nothing is changed on a read-only connection, nor in a transaction of the user", async () => {
  const plan = planOf([change("ALTER TABLE notes ADD COLUMN extra int")])
  const before = partsOf("notes")
  await withConnection(targetWith({ readOnly: true }), async (connection) => {
    const error = await errorOf(data.changeStructure(connection, plan))
    assert.ok(error instanceof RefusedError)
    assert.equal(error.message, "This profile is read-only. Nothing was changed.")
  })
  await withConnection(targetWith(), async (connection) => {
    await connection.query("BEGIN; UPDATE notes SET size = 9 WHERE id = 1")
    const error = await errorOf(data.changeStructure(connection, plan))
    assert.ok(error instanceof RefusedError)
    assert.match(error.message, /^A transaction is open\. Run COMMIT or ROLLBACK/)
    assert.equal(connection.transactionState, "in-transaction")
    assert.equal(await readValue(connection, "SELECT size FROM notes WHERE id = 1"), "9")
    await connection.query("ROLLBACK")
  })
  assert.equal(partsOf("notes"), before)
})

test("a connection lost during the commit says that the table may have been changed", async () => {
  await withConnection(targetWith(), async (connection) => {
    const plan = planOf([
      change("CREATE INDEX fatal_id ON fatal (id)"),
      // The trigger ends the session at the commit.
      change("INSERT INTO fatal VALUES (2)"),
    ])
    const error = await connectionErrorOf(data.changeStructure(connection, plan))
    assert.equal(error.problem, "lost")
    assert.match(error.message, /The table may have been changed: read its structure again/)
    assert.equal(partsOf("fatal"), "id\nfatal_pkey")
  })
})
