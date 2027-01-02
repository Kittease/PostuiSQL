// What every engine must do, whatever its server: each one runs these checks on a copy of its seed,
// from test/engines/<engine>/checks.int.test.ts. What only one engine has is tested beside its code.
//
// A capability that an engine does not have is checked to be refused, never skipped: an engine that
// pretends would let a write through.
import assert from "node:assert/strict"
import { test } from "node:test"
import type { Relation, RelationRef } from "../../src/core/catalog.ts"
import type { ApplyFailure, Change } from "../../src/core/change.ts"
import type { Connection, ConnectionTarget } from "../../src/core/connection.ts"
import { defaultEngineId, type Engine, type EngineDriver } from "../../src/core/engine.ts"
import { isCancelled, RefusedError, ServerError } from "../../src/core/errors.ts"
import type { RowSource } from "../../src/core/import.ts"
import { serverTarget } from "../../src/core/profile.ts"
import type { Row, Value } from "../../src/core/result.ts"
import { analyzeEditability } from "../../src/db/editability.ts"
import { CsvParser, csvWriter } from "../../src/io/csv.ts"
import { jsonWriter } from "../../src/io/json.ts"
import { resultColumns } from "../../src/io/result-columns.ts"
import { writeAll } from "../../src/io/rows.ts"
import { insertWriter } from "../../src/io/sql.ts"
import { errorOf, readValue, same } from "../helpers/connection.ts"
import type { EngineDatabase } from "../helpers/db.ts"

/** An engine, a copy of its seed, and the SQL that the checks cannot write for every engine. */
export interface EngineUnderTest {
  readonly engine: Engine
  readonly driver: EngineDriver
  readonly database: EngineDatabase
  /** The schema of a table that is created without one. */
  readonly schema: string
  /** The table of the seed with a million rows, whose `id` goes from 1 to 1,000,000. */
  readonly events: RelationRef
  /** A query that takes a minute. */
  readonly slow: string
  /**
   * The ways to write to `notes` that only this engine has, and those to lift what makes a
   * connection read-only. Each one must be refused on such a connection.
   */
  readonly writes: readonly string[]
}

/** How many rows the tables of every seed have, without those that only one engine has. */
const seeded: readonly (readonly [table: string, rows: number])[] = [
  ["customers", 2000],
  ["products", 40],
  ["orders", 20_000],
  ["order_items", 50_000],
  ["order_lines", 5000],
  ["order_line_returns", 200],
  ["newsletter_signups", 100],
]

const windowSize = 200
const eventCount = 1_000_000

/** Written the same way in every engine. */
const createNotes = "CREATE TABLE notes (id int PRIMARY KEY, label varchar(40), size int NOT NULL)"
const everyNote = "SELECT id, label, size FROM notes ORDER BY id"
const untouched = "1|one|1\n2|two|2\n3||3"

function resetNotes({ database }: EngineUnderTest): void {
  database.run(
    "DELETE FROM notes; INSERT INTO notes VALUES (1, 'one', 1), (2, 'two', 2), (3, NULL, 3)",
  )
}

function notesOf({ database }: EngineUnderTest): string {
  return database.run(everyNote)
}

/** The same server, with or without the right to write. */
export function targetWith(target: ConnectionTarget, readOnly: boolean): ConnectionTarget {
  const { host, port, database, user, sslMode, sslRootCert, engine } = target
  return serverTarget(
    { host, port, database, user, sslMode, sslRootCert, readOnly },
    engine ?? null,
    target.allowCleartextPassword === true,
    target.channelBinding ?? null,
    target.ssh ?? null,
  )
}

/** Opens a connection. A busy server can take longer than the time it has otherwise. */
function open(
  { engine, driver, database }: EngineUnderTest,
  readOnly: boolean,
): Promise<Connection> {
  const { target, password } = engine.profile.readUrl(database.url)
  return driver.connections.connect(
    targetWith(target, readOnly),
    password === null ? null : password.reveal(),
    { timeoutMs: 60_000 },
  )
}

async function connected(
  subject: EngineUnderTest,
  use: (connection: Connection) => Promise<void>,
  readOnly = false,
): Promise<void> {
  const connection = await open(subject, readOnly)
  try {
    await use(connection)
  } finally {
    await connection.close()
  }
}

/** Waits for PostuiSQL to refuse, before it asks the server. */
async function refused(promise: Promise<unknown>, what: string): Promise<void> {
  const error = await errorOf(promise)
  assert.ok(error instanceof RefusedError, `${what}: ${String(error)}`)
}

/** A table of the schema where `notes` is. */
async function relationOf(
  { driver, schema }: EngineUnderTest,
  connection: Connection,
  name: string,
): Promise<Relation> {
  const { relations } = await driver.catalog.snapshot(connection)
  const relation = relations.find((one) => one.schema === schema && one.name === name)
  assert.ok(relation !== undefined, `the catalog has no ${schema}.${name}`)
  return relation
}

/** Checks that a read-only connection refuses every write, or that the engine opens none. */
export async function checkReadOnly(subject: EngineUnderTest): Promise<void> {
  const { engine, driver, writes, schema } = subject
  resetNotes(subject)
  if (!engine.capabilities.readOnly) {
    await refused(
      open(subject, true).then((connection) => connection.close()),
      "a read-only connection to an engine that cannot promise it",
    )
    return
  }
  await connected(
    subject,
    async (connection) => {
      const common = [
        "INSERT INTO notes VALUES (4, 'four', 4)",
        "UPDATE notes SET size = 0",
        "DELETE FROM notes",
        "DROP TABLE notes",
        "CREATE TABLE made (id int)",
      ]
      for (const sql of [...common, ...writes]) {
        for (const attempt of [
          () => connection.query(sql),
          () => connection.query(`SELECT 1; ${sql}`),
          () => connection.execute(sql, []),
          () => connection.openPortal(sql, []).then((portal) => portal.fetch(1)),
        ]) {
          const error = await errorOf(attempt())
          assert.ok(
            error instanceof RefusedError ||
              (error instanceof ServerError && error.problem === "read-only"),
            `${sql}: ${String(error)}`,
          )
        }
      }
      const relation = await relationOf(subject, connection, "notes")
      const change: Change = {
        kind: "delete",
        id: "gone",
        relation: { schema, name: "notes" },
        key: [{ column: "id", value: "1" }],
        original: [],
      }
      await refused(driver.data.apply(connection, [change]), "the change queue")
      const columns = relation.columns
      const rows: Row[] = [["4", "four", "4"]]
      await refused(driver.data.importRows(connection, { relation, columns, rows }), "an import")
      assert.equal(await readValue(connection, "SELECT count(*) FROM notes"), "3")
    },
    true,
  )
  assert.equal(notesOf(subject), untouched)
}

/** Checks that `:explain` runs what the engine says that it can, undoes it, and refuses the rest. */
export async function checkExplain(subject: EngineUnderTest): Promise<void> {
  const { engine } = subject
  const { explain } = engine.capabilities
  const read = "SELECT label FROM notes WHERE size > 1"
  const write = "UPDATE notes SET size = size + 1"
  resetNotes(subject)
  await connected(subject, async (connection) => {
    for (const sql of [read, write]) {
      const { plans, text } = await engine.readPlan(connection, sql, { analyze: false })
      const [plan] = plans
      assert.ok(plan !== undefined && plan.root.label !== "" && text !== "", sql)
      assert.equal(plan.executionMs, null, sql)
      const measure = () => engine.readPlan(connection, sql, { analyze: true })
      if (explain === "measure" || (explain === "measure-reads" && sql === read)) {
        assert.equal((await measure()).plans.length, 1, sql)
      } else {
        await refused(measure(), `measuring ${sql}`)
      }
      assert.equal(connection.transactionState, "idle")
    }
  })
  assert.equal(notesOf(subject), untouched)
}

/** Checks that the names of the databases are given, or refused when `:db` can go to no other. */
export async function checkDatabases(subject: EngineUnderTest): Promise<void> {
  const { engine, driver, database } = subject
  await connected(subject, async (connection) => {
    const names = driver.catalog.databases(connection)
    if (engine.capabilities.databases) {
      assert.ok((await names).includes(database.name))
    } else {
      await refused(names, "the list of databases")
    }
  })
}

/** Declares the tests that every engine passes. Call it once, at the top of a file. */
export function checkEngine(subject: EngineUnderTest): void {
  const { engine, driver, database, schema, events } = subject
  const { dialect } = engine
  const notes: RelationRef = { schema, name: "notes" }
  database.run(createNotes)

  test("connects, and names the server", async () => {
    await connected(subject, async (connection) => {
      assert.ok(engine.describeServer(connection.server).startsWith(`${engine.name} `))
      assert.equal(await readValue(connection, "SELECT 1"), "1")
    })
    const { target, password } = engine.profile.readUrl(database.url)
    // Without its engine, it would be taken for a server of PostgreSQL.
    assert.equal(target.engine ?? defaultEngineId, engine.id)
    if (password !== null) {
      const wrong = driver.connections.connect(target, `${password.reveal()}?`)
      const error = await errorOf(wrong)
      assert.ok(error instanceof ServerError, String(error))
      assert.equal(error.problem, "wrong-password")
    }
  })

  test("names the databases of the server, if there are several", () => checkDatabases(subject))

  test("has the shop of the seed", async () => {
    await connected(subject, async (connection) => {
      for (const [table, rows] of seeded) {
        const { kind, columns } = await relationOf(subject, connection, table)
        assert.equal(kind, "table")
        assert.ok(columns.length > 0)
        const name = dialect.relationName({ schema, name: table })
        const count = await readValue(connection, `SELECT count(*) FROM ${name}`)
        assert.equal(count, String(rows), table)
      }
    })
  })

  test("writes the schema of a name only when there are schemas", () => {
    const name = dialect.quoteIdentifier(notes.name)
    const full = `${dialect.quoteIdentifier(schema)}.${name}`
    assert.equal(dialect.relationName(notes), engine.capabilities.schemas ? full : name)
  })

  test("cancels a statement, and the connection can go on", async () => {
    await connected(subject, async (connection) => {
      const controller = new AbortController()
      const aborted = errorOf(connection.query(subject.slow, { signal: controller.signal }))
      setTimeout(() => controller.abort(), 50)
      assert.ok(isCancelled(await aborted))
      assert.equal(await readValue(connection, "SELECT 1"), "1")

      const limited = await errorOf(connection.query(subject.slow, { timeoutMs: 50 }))
      assert.ok(isCancelled(limited), String(limited))
      assert.equal(await readValue(connection, "SELECT 2"), "2")
      assert.equal(connection.transactionState, "idle")
    })
  })

  test("refuses every write when it is read-only", () => checkReadOnly(subject))

  test("reads a million rows in windows, up to the last one", async () => {
    await connected(subject, async (connection) => {
      const sql = `SELECT * FROM ${dialect.relationName(events)} ORDER BY id`
      const source = await driver.data.open(connection, sql, [], { windowSize })
      const idsAt = async (offset: number) => {
        const { rows } = await source.fetch(offset, windowSize)
        return rows.map((row): Value => row[0] ?? null)
      }
      const ids = (first: number) =>
        Array.from({ length: windowSize }, (_, index): Value => String(first + index))
      assert.equal(source.fields[0]?.name, "id")
      same(await idsAt(0), ids(1))
      same(await idsAt(500_000), ids(500_001))
      assert.equal(await source.countRows(), eventCount)
      same(await idsAt(eventCount - windowSize), ids(eventCount - windowSize + 1))
      same(await idsAt(eventCount), [])
      await source.close()
    })
  })

  test("tells which table and which row a value comes from", async () => {
    await connected(subject, async (connection) => {
      const sql = "SELECT size, id, label AS text, size + 1 AS more FROM notes"
      const { fields } = await driver.data.open(connection, sql)
      const catalog = await driver.catalog.snapshot(connection)
      const { columns, rows } = analyzeEditability(fields, sql, catalog, engine)
      assert.deepEqual(
        columns.map((column) => (column.kind === "editable" ? column.column : null)),
        ["size", "id", "label", null],
      )
      // Where a row is written, and where a row is deleted from.
      for (const place of [columns[0], rows]) {
        assert.ok(place?.kind === "editable")
        assert.deepEqual(place.relation, notes)
        assert.deepEqual(place.key, [{ column: "id", field: 1 }])
      }
    })
  })

  const resize = (id: string, row: string, from: string, value: string): Change => ({
    kind: "update",
    id,
    relation: notes,
    key: [{ column: "id", value: row }],
    edits: [{ column: "size", from, to: { kind: "value", value } }],
  })
  const add = (id: string, row: string, size: string | null): Change => ({
    kind: "insert",
    id,
    relation: notes,
    values: [
      { column: "id", to: { kind: "value", value: row } },
      { column: "size", to: { kind: "value", value: size } },
    ],
  })

  test("writes the queue, and gives the rows as they became", async () => {
    resetNotes(subject)
    await connected(subject, async (connection) => {
      const relabel: Change = {
        kind: "update",
        id: "relabel",
        relation: notes,
        key: [{ column: "id", value: "3" }],
        edits: [{ column: "label", from: null, to: { kind: "value", value: "it's 3" } }],
      }
      const remove: Change = {
        kind: "delete",
        id: "remove",
        relation: notes,
        key: [{ column: "id", value: "2" }],
        original: [{ column: "label", value: "two" }],
      }
      const changes = [relabel, add("add", "4", "4"), remove]
      const result = await driver.data.apply(connection, changes)
      assert.ok(result.ok, "It was refused.")
      const became = new Map(
        result.applied.map(({ changeId, row }): [string, string | null] => [
          changeId,
          row === null ? null : row.map(({ column, value }) => `${column}=${value}`).join(" "),
        ]),
      )
      assert.equal(became.size, 3)
      assert.equal(became.get("relabel"), "id=3 label=it's 3 size=3")
      assert.equal(became.get("add"), "id=4 label=null size=4")
      assert.equal(became.get("remove"), null)
    })
    assert.equal(notesOf(subject), "1|one|1\n3|it's 3|3\n4||4")
  })

  test("writes nothing when one change fails, and names it", async () => {
    resetNotes(subject)
    await connected(subject, async (connection) => {
      const failure = async (bad: Change): Promise<ApplyFailure> => {
        const result = await driver.data.apply(connection, [resize("good", "1", "1", "10"), bad])
        assert.ok(!result.ok, "It was accepted.")
        assert.equal(connection.transactionState, "idle")
        assert.equal(notesOf(subject), untouched)
        return result
      }
      // As if someone else had written 7 in place of 2.
      const changed = await failure(resize("changed", "2", "7", "20"))
      assert.equal(changed.changeId, "changed")
      assert.equal(changed.problem, "conflict")
      const gone = await failure(resize("gone", "9", "9", "90"))
      assert.equal(gone.changeId, "gone")
      assert.equal(gone.problem, "conflict")
      for (const change of [add("taken", "3", "3"), add("empty", "5", null)]) {
        const constraint = await failure(change)
        assert.equal(constraint.changeId, change.id)
        assert.equal(constraint.problem, "constraint")
      }
    })
  })

  test("imports rows, or none and names the bad one", async () => {
    resetNotes(subject)
    await connected(subject, async (connection) => {
      const relation = await relationOf(subject, connection, "notes")
      const columns = relation.columns
      const rowsFrom = (first: number) =>
        Array.from({ length: 1200 }, (_, index): Row => {
          const id = String(first + index)
          return [id, `n${id}`, id]
        })
      const rows = rowsFrom(100)
      const written = await driver.data.importRows(connection, { relation, columns, rows })
      same(written, { ok: true, count: 1200 })
      assert.equal(database.run("SELECT count(*), sum(size) FROM notes"), "1203|839406")

      // One that our own check finds, and one that only the server can refuse.
      for (const [bad, row] of [
        [700, ["9700", "n", "many"]],
        [1100, ["1", "n", "1"]],
      ] as [number, Row][]) {
        const some = rowsFrom(9000).map((one, index) => (index === bad - 1 ? row : one))
        const failed = await driver.data.importRows(connection, { relation, columns, rows: some })
        assert.ok(!failed.ok, "It was accepted.")
        assert.deepEqual([failed.firstRow, failed.lastRow], [bad, bad])
        assert.equal(database.run("SELECT count(*) FROM notes"), "1203")
      }
    })
  })

  test("imports the rows of a source, or none and names the bad one", async () => {
    resetNotes(subject)
    await connected(subject, async (connection) => {
      const relation = await relationOf(subject, connection, "notes")
      const columns = relation.columns
      /** Gives 1,200 rows, 400 at a time. The one numbered `bad` has an id that is taken. */
      const sourceWith = (bad: number): RowSource => ({
        open: async () => {
          let given = 0
          return {
            next: async () => {
              const rows = Array.from({ length: given < 1200 ? 400 : 0 }, (_, index): Row => {
                const row = given + index + 1
                return [row === bad ? "1" : String(100 + row), `n${row}`, "1"]
              })
              given += rows.length
              return rows.length === 0 ? null : rows
            },
            close: async () => {
              given = 1200
            },
          }
        },
      })
      const source = sourceWith(1100)
      const failed = await driver.data.importSource(connection, { relation, columns, source })
      assert.ok(!failed.ok, "It was accepted.")
      assert.deepEqual([failed.firstRow, failed.lastRow], [1100, 1100])
      assert.equal(database.run("SELECT count(*) FROM notes"), "3")
      const good = { relation, columns, source: sourceWith(0) }
      same(await driver.data.importSource(connection, good), { ok: true, count: 1200 })
      assert.equal(database.run("SELECT count(*) FROM notes"), "1203")
    })
  })

  test("reads back what it exports, in CSV, JSON and SQL", async () => {
    resetNotes(subject)
    await connected(subject, async (connection) => {
      const relation = await relationOf(subject, connection, "notes")
      const columns = relation.columns
      const labels = [
        "it's",
        'a "b", c',
        "back\\slash \\' \\n",
        "two\nlines",
        "",
        "é 日本 🐬",
        null,
      ]
      const rows = labels.map((label, index): Row => [String(index + 1), label, "5"])
      const read = async (): Promise<readonly Row[]> => {
        const [result] = await connection.query(everyNote)
        return result?.rows ?? []
      }
      const empty = () => database.run("DELETE FROM notes")

      empty()
      await driver.data.importRows(connection, { relation, columns, rows })
      const source = await driver.data.open(connection, everyNote)
      const exported: Row[] = []
      await source.readAll(async (page) => {
        exported.push(...page)
      })
      const { fields } = source
      await source.close()
      same(exported, rows)

      const parser = new CsvParser()
      const csv = writeAll(csvWriter(fields.map(({ name }) => name)), exported)
      const [header, ...parsed] = [...parser.push(csv), ...parser.end()]
      same(header ?? [], ["id", "label", "size"])
      same(parsed, rows)

      const shown = resultColumns(fields, engine.types(connection.types))
      assert.deepEqual(
        JSON.parse(writeAll(jsonWriter(shown), exported)),
        labels.map((label, index) => ({ id: index + 1, label, size: 5 })),
      )

      const written = columns.map(({ name, typeOid }) => ({ name, typeOid }))
      const sql = writeAll(insertWriter(written, { schema, table: "notes" }, dialect), exported)
      empty()
      await connection.query(sql)
      same(await read(), rows)
    })
  })

  test("explains a statement, and runs only what it says that it can", () => checkExplain(subject))
}
