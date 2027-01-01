// How a filter and a sort change a query of MySQL or MariaDB.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  addCondition,
  addSort,
  type Condition,
  readFilters,
  removeCondition,
  type Sort,
} from "../../sql/rewrite.ts"
import { mariadbDialect } from "../mariadb/dialect.ts"
import { mysqlDialect } from "./dialect.ts"

const filter: Condition = { kind: "column", column: "n", operator: "=", values: ["1"], typeOid: 3 }
const sort: Sort = { kind: "column", column: "order", descending: true }

const cases: [sql: string, filtered: string][] = [
  ["select * from `t`", "select * from `t`\nWHERE n = 1"],
  ["select * from t where a = 1 # b", "select * from t where a = 1\n  AND n = 1 # b"],
  // These bind less tightly than AND.
  ["select * from t where a || b", "select * from t where (a || b)\n  AND n = 1"],
  ["select * from t where a and b || c", "select * from t where (a and b || c)\n  AND n = 1"],
  ["select * from t where a xor b", "select * from t where (a xor b)\n  AND n = 1"],
  ["select * from t where @a := b", "select * from t where (@a := b)\n  AND n = 1"],
  ["select * from t where a && b", "select * from t where a && b\n  AND n = 1"],
  // These cannot be changed in place.
  ["select * from t limit 3, 4", "SELECT * FROM (select * from t limit 3, 4) AS q\nWHERE n = 1"],
  [
    "select * from t force index (i)",
    "SELECT * FROM (select * from t force index (i)) AS q\nWHERE n = 1",
  ],
  [
    "select * from t /*! where a */",
    "SELECT * FROM (select * from t /*! where a */) AS q\nWHERE n = 1",
  ],
]

for (const [name, dialect] of [
  ["MySQL", mysqlDialect],
  ["MariaDB", mariadbDialect],
] as const) {
  describe(`for ${name}`, () => {
    for (const [sql, filtered] of cases) {
      test(`a filter is added to ${JSON.stringify(sql)}, and removed`, () => {
        assert.equal(addCondition(sql, filter, dialect), filtered)
        const last = (readFilters(filtered, dialect)?.conditions.length ?? 0) - 1
        assert.equal(removeCondition(filtered, last, dialect), sql)
      })
    }

    test("a sort has backquotes when its column needs them", () => {
      const sorted = addSort("select * from t", sort, dialect)
      assert.equal(sorted, "select * from t\nORDER BY `order` DESC")
      assert.deepEqual(readFilters(sorted, dialect)?.sorts, [sort])
    })

    test("a value with quotes and backslashes is read back", () => {
      const condition: Condition = {
        kind: "column",
        column: "My Column",
        operator: "=",
        values: ["a'\\"],
      }
      const filtered = addCondition("select * from t", condition, dialect)
      assert.equal(filtered, "select * from t\nWHERE `My Column` = 'a''\\\\'")
      assert.deepEqual(readFilters(filtered, dialect)?.conditions, [condition])
    })
  })
}
