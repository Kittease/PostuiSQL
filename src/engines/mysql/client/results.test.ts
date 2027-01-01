import assert from "node:assert/strict"
import { test } from "node:test"
import { RefusedError } from "../../../core/index.ts"
import { splitStatements } from "../../../sql/statements.ts"
import { mysqlDialect } from "../dialect.ts"
import type { TextResult } from "./answers.ts"
import { columnNumber, tableNumber, toField } from "./origins.ts"
import type { ColumnPacket } from "./packets.ts"
import { checkedValues } from "./parameters.ts"
import { commandOf, mainResult, otherResults, toNotices, toResultSet } from "./results.ts"

function column(changes: Partial<ColumnPacket> = {}): ColumnPacket {
  return {
    schema: "shop",
    table: "o",
    originalTable: "orders",
    name: "label",
    originalName: "name",
    extendedType: "",
    charset: 45,
    length: 20,
    type: 253,
    flags: 0,
    decimals: 0,
    ...changes,
  }
}

function result(columns: readonly ColumnPacket[], rows: string[][], affectedRows = 0): TextResult {
  return { columns, rows, affectedRows, warnings: 0, info: "" }
}

test("the command tag says what ran, with the count of its rows", () => {
  const tags: [sql: string, tag: string][] = [
    ["select 1", "SELECT 3"],
    ["WITH a AS (SELECT 1) SELECT * FROM a", "SELECT 3"],
    ["TABLE t", "SELECT 3"],
    ["insert into t values (1)", "INSERT 3"],
    ["REPLACE INTO t VALUES (1)", "REPLACE 3"],
    ["DELETE FROM t", "DELETE 3"],
    ["CREATE OR REPLACE ALGORITHM = MERGE VIEW v AS SELECT 1", "CREATE VIEW"],
    ["create unique index i on t (a)", "CREATE INDEX"],
    ["DROP TEMPORARY TABLE t", "DROP TABLE"],
    ["TRUNCATE TABLE t", "TRUNCATE"],
    ["start transaction read only", "START TRANSACTION"],
    ["commit", "COMMIT"],
    ["SHOW TABLES", "SHOW"],
    ["CALL p()", "CALL"],
    ["SET @a = 1", "SET"],
  ]
  for (const [sql, tag] of tags) {
    const [statement] = splitStatements(sql, mysqlDialect)
    assert.ok(statement !== undefined)
    assert.equal(commandOf(statement, 3), tag, sql)
  }
})

test("a procedure shows its first result with rows, and tells of the others", () => {
  const first = result([column()], [["a"]])
  const second = result([column()], [["b"], ["c"]])
  const end = result([], [], 4)
  assert.equal(mainResult([first, second, end]), first)
  assert.equal(mainResult([end]), end)
  assert.equal(otherResults([first, end]).length, 0)
  assert.match(otherResults([first, second, end])[0]?.message ?? "", /gave 2 results/)
  const [call] = splitStatements("CALL p()", mysqlDialect)
  assert.ok(call !== undefined)
  const shown = toResultSet(call, [first, end], [])
  assert.deepEqual([shown.command, shown.rowCount, shown.fields.length], ["CALL", 1, 1])
  const ended = toResultSet(call, [end], [])
  assert.deepEqual([ended.command, ended.rowCount], ["CALL", null])
})

test("a note of the server is a notice, and the rest are warnings", () => {
  const notices = toNotices([
    ["Note", "1051", "Unknown table"],
    ["Warning", "1292", "Truncated"],
    ["Error", "1292", "Wrong"],
  ])
  assert.deepEqual(
    notices.map(({ severity, code, message }) => `${severity} ${code} ${message}`),
    ["NOTICE 1051 Unknown table", "WARNING 1292 Truncated", "WARNING 1292 Wrong"],
  )
})

test("a table and a column keep their number, and what is computed has none", () => {
  const field = toField(column())
  assert.equal(field.name, "label")
  assert.equal(field.tableOid, tableNumber("shop", "orders"))
  assert.equal(field.columnNumber, columnNumber("shop", "orders", "name"))
  assert.ok(field.tableOid > 0 && field.columnNumber > 0)
  assert.notEqual(tableNumber("shop", "orders"), tableNumber("other", "orders"))
  assert.notEqual(columnNumber("shop", "orders", "id"), field.columnNumber)
  for (const changes of [{ schema: "" }, { originalTable: "" }, { originalName: "" }]) {
    const computed = toField(column(changes))
    assert.deepEqual([computed.tableOid, computed.columnNumber], [0, 0])
  }
})

test("a value that cannot be of the type of its parameter is refused", () => {
  const accepted: [type: number, value: string | null][] = [
    ...([" 42 ", "-1", "+7", null] as const).map((v): [number, string | null] => [8, v]),
    ...(["1", "1.", ".5", "-1.5e-3"] as const).map((v): [number, string | null] => [246, v]),
    ...(["2026-12-31", "2026-1-2 10:20"] as const).map((v): [number, string | null] => [12, v]),
    // The server judges the others, and those whose type it does not tell.
    [253, "anything"],
    [6, "anything"],
  ]
  for (const [type, value] of accepted) {
    assert.deepEqual(checkedValues([value], [type]), [value])
  }
  // As SQL reads them, but only beside a whole number.
  const words = ["true", "FALSE", "true", "true"]
  assert.deepEqual(checkedValues(words, [1, 3, 253, null]), ["1", "0", "true", "true"])
  const refused: [type: number, value: string, message: RegExp][] = [
    [3, "abc", /^\$2: "abc" is not a valid integer\./],
    [3, "", /^\$2: "" is not a valid integer\./],
    [8, "1.5", /integer/],
    [5, "0x10", /number/],
    [10, "31/12/2026", /date/],
  ]
  for (const [type, value, message] of refused) {
    assert.throws(
      () => checkedValues([null, value], [type, type]),
      (error) => error instanceof RefusedError && message.test(error.message),
    )
  }
  assert.throws(() => checkedValues([], [253]), /needs 1 value, not 0/)
  assert.throws(() => checkedValues(["1"], []), /needs 0 values, not 1/)
})
