// What the admin queries of every engine must answer on its seed. Each one calls `checkAdmin` from its
// `checks.int.test.ts`, which also runs as a native executable. What only one engine has is tested
// beside its code.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { AdminQuery } from "../../src/core/admin.ts"
import type { Connection } from "../../src/core/connection.ts"
import type { Row } from "../../src/core/result.ts"
import { same } from "../helpers/connection.ts"
import { type EngineUnderTest, targetWith } from "./checks.ts"

/** What the checks cannot know of an engine. */
export interface AdminSubject {
  /** The URL of the database for an account that may only read, or null without accounts. */
  readonly readerUrl: string | null
  /** The end of the name of the database that holds the events. */
  readonly database: string
}

/** The rows of a query, and their columns by name. */
class Answer {
  readonly columns: readonly string[]
  readonly rows: readonly Row[]

  constructor(columns: readonly string[], rows: readonly Row[]) {
    this.columns = columns
    this.rows = rows
  }

  text(row: Row, column: string): string {
    const index = this.columns.indexOf(column)
    assert.ok(index >= 0, `there is no column ${column}`)
    return row[index] ?? ""
  }

  number(row: Row, column: string): number {
    const text = this.text(row, column)
    assert.match(text, /^\d+(?:\.\d+)?$/, column)
    return Number(text)
  }
}

/** Runs a query as the Results panel does. */
async function answerOf(
  { driver }: EngineUnderTest,
  connection: Connection,
  { sql, missing }: AdminQuery,
): Promise<Answer> {
  assert.ok(sql !== null, missing)
  const source = await driver.data.open(connection, sql)
  same(
    source.notices.map(({ message }) => message),
    [],
  )
  const rows: Row[] = []
  await source.readAll(async (page) => {
    rows.push(...page)
  })
  const columns = source.fields.map(({ name }) => name)
  await source.close()
  return new Answer(columns, rows)
}

/** Checks that the megabytes are those of the bytes, and that the largest comes first. */
function checkOrder(answer: Answer): void {
  let last = Number.POSITIVE_INFINITY
  for (const row of answer.rows) {
    // That of a database where the account may not connect is not known.
    if (answer.text(row, "total_bytes") !== "") {
      const bytes = answer.number(row, "total_bytes")
      assert.ok(bytes <= last, `${bytes} comes after ${last}`)
      last = bytes
      const difference = answer.number(row, "total_mb") - bytes / 1024 / 1024
      assert.ok(Math.abs(difference) < 0.051, `${bytes} bytes`)
    }
  }
}

async function checkSizes(
  subject: EngineUnderTest,
  given: AdminSubject,
  connection: Connection,
): Promise<void> {
  const { engine, schema, events } = subject
  const { sizes } = engine.admin

  const tables = await answerOf(subject, connection, sizes.tables)
  const common = ["schema", "name", "total_mb", "data_bytes", "index_bytes", "total_bytes"]
  same(
    tables.columns.filter((name) => name !== "estimated_rows"),
    common,
  )
  checkOrder(tables)
  // The server also has the databases of the other tests.
  const own = tables.rows.filter((row) =>
    [schema, events.schema].includes(tables.text(row, "schema")),
  )
  for (const row of own) {
    const parts = tables.number(row, "data_bytes") + tables.number(row, "index_bytes")
    assert.equal(tables.number(row, "total_bytes"), parts, tables.text(row, "name"))
  }
  const [largest] = own
  assert.ok(largest !== undefined)
  assert.equal(tables.text(largest, "name"), events.name)
  assert.equal(tables.text(largest, "schema"), events.schema)
  // A million rows, in every engine.
  assert.ok(tables.number(largest, "data_bytes") > 50_000_000)
  const names = own.map((row) => tables.text(row, "name"))
  assert.ok(names.includes("orders") && names.includes("Odd Names"), names.join(", "))
  assert.ok(!names.includes("v_monthly_revenue"))

  const indexes = await answerOf(subject, connection, sizes.indexes)
  same(indexes.columns, ["schema", "name", "table", "total_mb", "total_bytes"])
  checkOrder(indexes)
  const ofEvents = indexes.rows.filter(
    (row) =>
      indexes.text(row, "schema") === events.schema && indexes.text(row, "table") === events.name,
  )
  assert.ok(ofEvents.some((row) => indexes.text(row, "name") === "events_happened_at_idx"))
  // Where the primary key holds the rows of its table, it is counted with the data.
  const sum = ofEvents
    .filter((row) => indexes.text(row, "name") !== "PRIMARY")
    .reduce((total, row) => total + indexes.number(row, "total_bytes"), 0)
  const expected = tables.number(largest, "index_bytes")
  assert.ok(Math.abs(sum - expected) <= expected * 0.02, `${sum} is not ${expected}`)

  const databases = await answerOf(subject, connection, sizes.databases)
  same(databases.columns.slice(0, 2), ["name", "total_mb"])
  checkOrder(databases)
  const database = databases.rows.find((row) =>
    databases.text(row, "name").endsWith(given.database),
  )
  assert.ok(database !== undefined, `${given.database} is not listed`)
  const total = databases.number(database, "total_bytes")
  assert.ok(total >= tables.number(largest, "total_bytes"), String(total))
}

async function checkRights(subject: EngineUnderTest, connection: Connection): Promise<void> {
  const { roles, grants } = subject.engine.admin
  if (roles.sql !== null) {
    const answer = await answerOf(subject, connection, roles)
    assert.equal(answer.columns[0], "name")
    assert.ok(answer.rows.length > 0)
  }
  if (grants.sql !== null) {
    const answer = await answerOf(subject, connection, grants)
    same(
      // Only some engines tell the grants on a column.
      answer.columns.filter((name) => name !== "column"),
      ["grantee", "kind", "schema", "name", "privilege", "grantable"],
    )
    assert.ok(answer.rows.length > 0)
  }
}

/** Declares the tests of the admin queries. Call it once, after `checkEngine`. */
export function checkAdmin(subject: EngineUnderTest, given: AdminSubject): void {
  const { engine, driver, database } = subject

  describe("the admin queries answer", () => {
    const answers = async (url: string, readOnly: boolean) => {
      const { target, password } = engine.profile.readUrl(url)
      const connection = await driver.connections.connect(
        targetWith(target, readOnly),
        password === null ? null : password.reveal(),
        { timeoutMs: 60_000 },
      )
      try {
        await checkSizes(subject, given, connection)
        await checkRights(subject, connection)
        assert.equal(connection.transactionState, "idle")
      } finally {
        await connection.close()
      }
    }

    test("when the connection can write", () => answers(database.url, false))

    test("when the profile is read-only", () => answers(database.url, true))

    const { readerUrl } = given
    if (readerUrl !== null) {
      test("when the account may only read", () => answers(readerUrl, false))
    }
  })
}
