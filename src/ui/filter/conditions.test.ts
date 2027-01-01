import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { computedField } from "../../core/fakes/index.ts"
import type { TypeDefinition } from "../../core/index.ts"
import { readFilters } from "../../engines/postgresql/sql.ts"
import type { Condition, FilterOperator } from "../../sql/rewrite.ts"
import {
  buildCondition,
  type DraftCondition,
  type FilterColumn,
  formatValues,
  needsText,
  parseValues,
  valueProblem,
  valueText,
} from "./conditions.ts"
import { filterColumns, unknownColumn, withConditions } from "./testing.ts"

const status: TypeDefinition = {
  kind: "enum",
  oid: 90_001,
  arrayOid: 90_002,
  name: "order_status",
  labels: ["pending", "paid"],
}
const citext: TypeDefinition = {
  kind: "other",
  oid: 90_003,
  arrayOid: 90_004,
  name: "public.citext",
}

/** A column of that type. */
function column(typeOid: number): FilterColumn {
  const [found] = filterColumns([computedField("a", typeOid)], [status, citext])
  assert.ok(found)
  return found
}

const comparisons = ["=", "<>", "<", "<=", ">", ">="]
const nullChecks = ["IS NULL", "IS NOT NULL"]
const ordered = [...comparisons, "IN", ...nullChecks]
const strings = [...comparisons, "LIKE", "ILIKE", "IN", ...nullChecks]

describe("the operators", () => {
  const cases: readonly (readonly [type: string, oid: number, operators: readonly string[]])[] = [
    ["integer", 23, ordered],
    ["numeric", 1700, ordered],
    ["text", 25, strings],
    ["varchar", 1043, strings],
    ["an extension type of text", citext.oid, strings],
    ["enum", status.oid, ordered],
    ["timestamptz", 1184, ordered],
    ["uuid", 2950, ordered],
    ["inet, whose values are not checked", 869, ordered],
    ["boolean", 16, ["=", "<>", ...nullChecks]],
    ["xid", 28, ["=", "<>", "IN", ...nullChecks]],
    ["line", 628, ["=", "IN", ...nullChecks]],
    ["json", 114, nullChecks],
    ["point", 600, nullChecks],
  ]
  for (const [type, oid, operators] of cases) {
    test(`of ${type}`, () => {
      assert.deepEqual(column(oid).operators, operators)
    })
  }

  test("of a column that the rows do not have are all of them", () => {
    assert.deepEqual(unknownColumn("a").operators, strings)
  })
})

test("columns that share a name are left out", () => {
  const fields = [computedField("a"), computedField("b"), computedField("a")]
  assert.deepEqual(
    filterColumns(fields, []).map(({ name }) => name),
    ["b"],
  )
})

describe("the values", () => {
  const wrong: readonly (readonly [oid: number, operator: string, text: string, RegExp])[] = [
    [23, "=", "12.5", /is not a valid integer/],
    [23, "IN", "1, x", /"x" is not a valid integer/],
    [23, "IN", "1,, 2", /^Separate the values with commas/],
    [1700, ">", "many", /is not a valid numeric/],
    [1082, "<", "2026-02-30", /is not a valid date/],
    [2950, "=", "42", /is not a valid uuid/],
    [status.oid, "=", "lost", /Choose one of: pending, paid\./],
    [25, "LIKE", "100\\", /^A pattern cannot end with one backslash/],
  ]
  for (const [oid, operator, text, message] of wrong) {
    test(`${operator} ${text} is refused for the type ${oid}`, () => {
      assert.match(valueProblem(column(oid), operator, text) ?? "", message)
    })
  }

  const right: readonly (readonly [oid: number, operator: FilterOperator, string, string[]])[] = [
    [23, "=", " 007 ", ["7"]],
    [23, "IN", "1, 2,3", ["1", "2", "3"]],
    [25, "=", "", [""]],
    [25, "=", "a, b", ["a, b"]],
    [25, "IN", '"a, b", c', ["a, b", "c"]],
    [25, "LIKE", "100\\\\", ["100\\\\"]],
    [25, "LIKE", "%a_", ["%a_"]],
    [16, "=", "true", ["t"]],
    // What was typed for another operator is not used.
    [23, "IS NULL", "x", []],
  ]
  for (const [oid, operator, text, values] of right) {
    test(`${operator} ${JSON.stringify(text)} is accepted for the type ${oid}`, () => {
      assert.equal(valueProblem(column(oid), operator, text), null)
      const condition = buildCondition(column(oid), operator, text)
      assert.deepEqual([condition.operator, condition.values], [operator, values])
      assert.equal(condition.typeOid, oid)
    })
  }

  test("an empty text is one only for text", () => {
    assert.equal(needsText(column(25), "="), false)
    assert.equal(needsText(column(25), "IN"), true)
    assert.equal(needsText(column(23), "="), true)
    assert.equal(needsText(column(23), "IS NULL"), false)
  })

  test("are shown as they are typed", () => {
    const read = (sql: string) => {
      const condition = readFilters(`SELECT * FROM t WHERE a ${sql}`)?.conditions[0]
      assert.ok(condition?.kind === "column")
      return condition
    }
    assert.equal(valueText(column(25), read("= 'it''s'")), "it's")
    assert.equal(valueText(column(25), read("in ('a, b', 'c')")), '"a, b", c')
    assert.equal(valueText(column(16), read("= true")), "true")
    assert.equal(valueText(column(16), read("= 'no'")), "false")
    assert.equal(valueText(column(16), read("= 'x'")), "x")
    assert.equal(valueText(column(23), read("is null")), "")
  })

  test("are shown as the small numbers that a server has in a boolean", () => {
    const condition = readFilters("SELECT * FROM t WHERE a = 5")?.conditions[0]
    assert.ok(condition?.kind === "column")
    const small = { ...column(16).codec, encode: (input: string) => input }
    assert.equal(valueText({ ...column(16), codec: small }, condition), "5")
  })
})

describe("the list of IN", () => {
  for (const values of [["a"], ["a", "b c"], ["", " a "], ['5" x', "a,b", '"'], ["{1,2}"]]) {
    test(`reads ${JSON.stringify(values)} back`, () => {
      assert.deepEqual(parseValues(formatValues(values)), values)
    })
  }
  for (const text of ["", " ", ",", "a,", ",a", '"a', '"a" b', 'a"b"']) {
    test(`refuses ${JSON.stringify(text)}`, () => {
      assert.equal(parseValues(text), null)
    })
  }
})

describe("withConditions", () => {
  const raw = (sql: string): Condition => ({ kind: "raw", sql })
  const kept = (origin: number): DraftCondition => ({
    condition: raw("not used"),
    origin,
    edited: false,
  })
  const edited = (origin: number, sql: string): DraftCondition => ({
    condition: raw(sql),
    origin,
    edited: true,
  })
  const added = (sql: string): DraftCondition => ({
    condition: raw(sql),
    origin: null,
    edited: true,
  })
  const three = "select * from t where a=1 and (b=2 or c=3) and d=4 order by a;"
  const cases: readonly (readonly [string, string, number, readonly DraftCondition[], string])[] = [
    ["keeps the text", three, 3, [kept(0), kept(1), kept(2)], three],
    [
      "removes one, and changes another",
      three,
      3,
      [kept(1), edited(2, "d > 4")],
      "select * from t where (b=2 or c=3) and d > 4 order by a;",
    ],
    [
      "changes one into two, and adds one",
      three,
      3,
      [edited(0, "a > 1 and a < 9"), kept(1), kept(2), added("e or f")],
      "select * from t where a > 1\n  AND a < 9 and (b=2 or c=3) and d=4\n  AND (e or f) order by a;",
    ],
    ["removes them all", three, 3, [], "select * from t order by a;"],
    [
      "wraps a query that cannot be edited",
      "select * from t limit 5",
      0,
      [added("a = 1"), added("b = 2")],
      "SELECT * FROM (select * from t limit 5) AS q\nWHERE a = 1\n  AND b = 2",
    ],
    [
      "replaces the only one of a wrapped query",
      "SELECT * FROM (select * from t where a = 1) AS q\nWHERE b = 2",
      1,
      [added("c = 3")],
      "SELECT * FROM (select * from t where a = 1) AS q\nWHERE c = 3",
    ],
    [
      "unwraps it without any",
      "SELECT * FROM (select * from t limit 5) AS q\nWHERE b = 2",
      1,
      [],
      "select * from t limit 5",
    ],
  ]
  for (const [name, sql, count, drafts, expected] of cases) {
    test(name, () => {
      assert.equal(readFilters(sql)?.conditions.length, count)
      assert.equal(withConditions(sql, count, drafts), expected)
    })
  }
})
