// How a statement of the change queue writes a value and finds it again. `client/values.int.test.ts`
// runs these statements.
import assert from "node:assert/strict"
import { test } from "node:test"
import type { Value } from "../../core/index.ts"
import { type Part, render } from "../../db/change-parts.ts"
import { mysqlDialect } from "./dialect.ts"
import { typeNumberOf } from "./type-numbers.ts"
import { assignedParts, sameKeyParts, sameValueParts } from "./value-parts.ts"

/** The statement that is sent with its values, then the one that is shown. */
function written(parts: readonly Part[]): [sql: string, values: readonly Value[], shown: string] {
  const { sql, params, display } = render(parts, mysqlDialect)
  return [sql, params, display]
}

function numberOf(type: string): number {
  const number = typeNumberOf(type)
  assert.ok(number !== null, type)
  return number
}

test("a value is assigned as its type reads it", () => {
  const cases: [type: string, value: Value, sql: string, sent: Value[], shown: string][] = [
    ["int", "42", "?", ["42"], "42"],
    ["int", null, "?", [null], "NULL"],
    ["tinyint(1)", "t", "?", ["1"], "1"],
    ["tinyint(1)", "f", "?", ["0"], "0"],
    ["tinyint(1)", "5", "?", ["5"], "5"],
    ["float", "0.1", "?", ["0.1"], "'0.1'"],
    [
      "bit(3)",
      "101",
      "CAST(CONV(?, 2, 10) AS UNSIGNED)",
      ["101"],
      "CAST(CONV('101', 2, 10) AS UNSIGNED)",
    ],
    ["blob", "\\x4142", "UNHEX(?)", ["4142"], "UNHEX('4142')"],
    ["blob", null, "?", [null], "NULL"],
    ["json", "[1]", "?", ["[1]"], "'[1]'"],
    ["datetime", "now", "NOW(6)", [], "NOW(6)"],
    ["varchar(5)", "now", "?", ["now"], "'now'"],
  ]
  for (const [type, value, sql, sent, shown] of cases) {
    assert.deepEqual(written(assignedParts("c", value, numberOf(type))), [sql, sent, shown])
  }
})

test("a value is found again exactly", () => {
  const cases: [type: string, value: Value, sql: string, sent: Value[]][] = [
    ["int", "42", "`c` <=> ?", ["42"]],
    ["int", null, "`c` IS NULL", []],
    ["float", "0.1", "`c` <=> ?", ["0.10000000149011612"]],
    ["double", "0.1", "`c` <=> ?", ["0.1"]],
    ["varchar(5)", "é", "CONVERT(`c` USING utf8mb4) <=> CAST(? AS BINARY)", ["é"]],
    ["json", "[1]", "CONVERT(`c` USING utf8mb4) <=> CAST(? AS BINARY)", ["[1]"]],
    ["bit(3)", "101", "`c` <=> CAST(CONV(?, 2, 10) AS UNSIGNED)", ["101"]],
    ["point", "\\x00", "`c` <=> UNHEX(?)", ["00"]],
    ["vector(1)", "\\x00", "CAST(`c` AS BINARY) <=> UNHEX(?)", ["00"]],
  ]
  for (const [type, value, sql, sent] of cases) {
    assert.deepEqual(written(sameValueParts("`c`", "c", value, numberOf(type))).slice(0, 2), [
      sql,
      sent,
    ])
  }
})

test("a key is compared as the server compares it, for its index", () => {
  const cases: [type: string, value: Value, sql: string, sent: Value[]][] = [
    ["int", "42", "`c` = ?", ["42"]],
    ["varchar(5)", "é", "`c` = ?", ["é"]],
    ["binary(1)", "\\x00", "`c` = UNHEX(?)", ["00"]],
    ["float", "0.1", "`c` = ?", ["0.10000000149011612"]],
    ["int", null, "`c` IS NULL", []],
  ]
  for (const [type, value, sql, sent] of cases) {
    assert.deepEqual(written(sameKeyParts("`c`", "c", value, numberOf(type))).slice(0, 2), [
      sql,
      sent,
    ])
  }
})
