import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { RefusedError } from "../core/errors.ts"
import {
  addCondition,
  addSort,
  type ColumnCondition,
  type ColumnSort,
  type Condition,
  clearFilters,
  conditionText,
  conditionTexts,
  type FilterOperator,
  readFilters,
  removeCondition,
  removeSort,
  replaceCondition,
  replaceSort,
  type Sort,
} from "./rewrite.ts"
import { splitStatements } from "./statements.ts"
import { tokenize } from "./tokenizer.ts"

const int4 = 23
const float4 = 700
const numeric = 1700
const boolean = 16

function where(
  column: string,
  operator: FilterOperator,
  values: ColumnCondition["values"] = [],
  typeOid?: number,
): ColumnCondition {
  const condition = { kind: "column", column, operator, values } as const
  return typeOid === undefined ? condition : { ...condition, typeOid }
}

function raw(sql: string): { kind: "raw"; sql: string } {
  return { kind: "raw", sql }
}

function by(column: string, descending = false): ColumnSort {
  return { kind: "column", column, descending }
}

const paid = where("status", "=", ["paid"])
const orders = "SELECT * FROM public.orders;"

/** Checks what holds for every rewritten text. */
function assertOneStatement(sql: string): void {
  assert.equal(
    tokenize(sql)
      .map((token) => token.text)
      .join(""),
    sql,
  )
  const statements = splitStatements(sql)
  assert.equal(statements.length, 1, sql)
  assert.equal(statements[0]?.wrappable, true, sql)
}

/** Queries that are edited in place, and the same with a condition and a sort added. */
const inPlace: [name: string, sql: string, filtered: string, sorted: string][] = [
  [
    "a table",
    orders,
    "SELECT * FROM public.orders\nWHERE status = 'paid';",
    "SELECT * FROM public.orders\nORDER BY total DESC;",
  ],
  [
    "no semicolon",
    "select * from orders",
    "select * from orders\nWHERE status = 'paid'",
    "select * from orders\nORDER BY total DESC",
  ],
  [
    "an alias and plain columns",
    'SELECT o.id, o."Total", o.* FROM ONLY shop.public.orders AS o',
    `SELECT o.id, o."Total", o.* FROM ONLY shop.public.orders AS o\nWHERE status = 'paid'`,
    'SELECT o.id, o."Total", o.* FROM ONLY shop.public.orders AS o\nORDER BY total DESC',
  ],
  [
    "columns named by words that are not reserved",
    "SELECT index, value FROM rows filter",
    "SELECT index, value FROM rows filter\nWHERE status = 'paid'",
    "SELECT index, value FROM rows filter\nORDER BY total DESC",
  ],
  [
    "a condition",
    "SELECT * FROM t WHERE a = 1;",
    "SELECT * FROM t WHERE a = 1\n  AND status = 'paid';",
    "SELECT * FROM t WHERE a = 1\nORDER BY total DESC;",
  ],
  [
    "a condition with OR",
    "SELECT * FROM t WHERE a = 1 AND b OR c",
    "SELECT * FROM t WHERE (a = 1 AND b OR c)\n  AND status = 'paid'",
    "SELECT * FROM t WHERE a = 1 AND b OR c\nORDER BY total DESC",
  ],
  [
    "OR already in parentheses",
    "SELECT * FROM t WHERE ( a OR b -- c\n)",
    "SELECT * FROM t WHERE (( a OR b -- c\n))\n  AND status = 'paid'",
    "SELECT * FROM t WHERE ( a OR b -- c\n)\nORDER BY total DESC",
  ],
  [
    "OR beside another condition",
    "SELECT * FROM t WHERE (a OR b) AND c",
    "SELECT * FROM t WHERE (a OR b) AND c\n  AND status = 'paid'",
    "SELECT * FROM t WHERE (a OR b) AND c\nORDER BY total DESC",
  ],
  [
    "BETWEEN and CASE",
    "SELECT * FROM t WHERE a BETWEEN 1 AND 2 AND CASE WHEN b OR c THEN d END",
    "SELECT * FROM t WHERE a BETWEEN 1 AND 2 AND CASE WHEN b OR c THEN d END\n  AND status = 'paid'",
    "SELECT * FROM t WHERE a BETWEEN 1 AND 2 AND CASE WHEN b OR c THEN d END\nORDER BY total DESC",
  ],
  [
    "a sort",
    "SELECT * FROM t ORDER BY coalesce(a, b), c DESC",
    "SELECT * FROM t\nWHERE status = 'paid' ORDER BY coalesce(a, b), c DESC",
    "SELECT * FROM t ORDER BY coalesce(a, b), c DESC, total DESC",
  ],
  [
    "comments",
    "-- a\nSELECT * -- b\nFROM t -- c\nWHERE a -- d\nORDER BY b -- e\n; -- f",
    "-- a\nSELECT * -- b\nFROM t -- c\nWHERE a\n  AND status = 'paid' -- d\nORDER BY b -- e\n; -- f",
    "-- a\nSELECT * -- b\nFROM t -- c\nWHERE a -- d\nORDER BY b, total DESC -- e\n; -- f",
  ],
  [
    "a query that is already wrapped",
    "SELECT * FROM (SELECT 1 AS a) AS q WHERE a = 1",
    "SELECT * FROM (SELECT 1 AS a) AS q WHERE a = 1\n  AND status = 'paid'",
    "SELECT * FROM (SELECT 1 AS a) AS q WHERE a = 1\nORDER BY total DESC",
  ],
]

/** Queries that have to be wrapped. */
const wrapped: [name: string, sql: string][] = [
  ["GROUP BY", "SELECT status, count(*) FROM orders GROUP BY status"],
  ["GROUP BY after WHERE", "SELECT status FROM orders WHERE a GROUP BY status"],
  ["HAVING", "SELECT id FROM orders HAVING true"],
  ["UNION", "SELECT id FROM a UNION SELECT id FROM b"],
  ["UNION after a sort in parentheses", "(SELECT id FROM a ORDER BY id) UNION (SELECT id FROM b)"],
  ["INTERSECT after WHERE", "SELECT id FROM a WHERE x INTERSECT SELECT id FROM b"],
  ["a CTE", "WITH a AS (SELECT 1 AS id) SELECT * FROM a"],
  ["LIMIT", "SELECT * FROM orders ORDER BY id LIMIT 10"],
  ["OFFSET", "SELECT * FROM orders OFFSET 10"],
  ["FETCH FIRST", "SELECT * FROM orders WHERE a FETCH FIRST ROW ONLY"],
  ["DISTINCT", "SELECT DISTINCT status FROM orders"],
  ["a window", "SELECT id FROM orders WINDOW w AS (ORDER BY id)"],
  ["an aggregate without GROUP BY", "SELECT count(*) FROM orders"],
  ["a renamed column", "SELECT id AS total FROM orders"],
  ["a column renamed without AS", "SELECT id total FROM orders"],
  ["an expression", "SELECT total * 2 FROM orders"],
  ["a join", "SELECT * FROM a JOIN b USING (id)"],
  ["a natural join", "SELECT * FROM a NATURAL JOIN b"],
  ["two tables", "SELECT * FROM a, b"],
  ["a function", "SELECT * FROM generate_series(1, 3)"],
  ["renamed columns", "SELECT * FROM orders AS o (a, b)"],
  ["a sample", "SELECT * FROM orders TABLESAMPLE system (1)"],
  ["a sub-select", "SELECT * FROM (SELECT 1) AS x WHERE a"],
  ["a join in parentheses", "SELECT * FROM (a CROSS JOIN b) AS q WHERE a"],
  ["a join that starts with a query", "SELECT * FROM ((SELECT 1) x CROSS JOIN b) AS q WHERE a"],
  ["a wrapped query without clauses", "SELECT * FROM (SELECT 1) AS q"],
  ["a wrapped query with a limit", "SELECT * FROM (SELECT 1) AS q WHERE a LIMIT 1"],
  ["no table", "SELECT 1"],
  ["VALUES", "VALUES (1, 'a;b')"],
  ["TABLE", "TABLE orders"],
  ["an unfinished condition", "SELECT * FROM t WHERE a BETWEEN 1"],
  ["a condition that ends with OR", "SELECT * FROM t WHERE a OR"],
  ["a condition that ends with a dot", "SELECT * FROM t WHERE a."],
  ["WHERE stuck to a name", 'SELECT * FROM "t"WHERE a'],
  ["ORDER BY stuck to a name", 'SELECT * FROM "t"ORDER BY a'],
]

describe("addCondition and addSort", () => {
  for (const [name, sql, filtered, sorted] of inPlace) {
    test(`edit in place: ${name}`, () => {
      assert.equal(addCondition(sql, paid), filtered)
      assert.equal(addSort(sql, by("total", true)), sorted)
      assertOneStatement(filtered)
      assertOneStatement(sorted)
    })
  }

  for (const [name, sql] of wrapped) {
    test(`wrap: ${name}`, () => {
      const filtered = `SELECT * FROM (${sql}) AS q\nWHERE status = 'paid'`
      assert.equal(addCondition(sql, paid), filtered)
      assert.equal(addSort(sql, by("total")), `SELECT * FROM (${sql}) AS q\nORDER BY total`)
      assertOneStatement(filtered)
      // The wrapped query is edited in place from there.
      assert.equal(addSort(filtered, by("total")), `${filtered}\nORDER BY total`)
    })
  }

  test("wrap a query on several lines between line breaks, without what is around it", () => {
    assert.equal(
      addCondition("-- a\nSELECT 1 -- b\n  AS status -- c\n; -- d", paid),
      "-- a\nSELECT * FROM (\nSELECT 1 -- b\n  AS status\n) AS q\nWHERE status = 'paid' -- c\n; -- d",
    )
  })

  test("the filter goes before the sort, whatever the order they are added in", () => {
    const expected = "SELECT * FROM public.orders\nWHERE status = 'paid'\nORDER BY total DESC;"
    assert.equal(addSort(addCondition(orders, paid), by("total", true)), expected)
    assert.equal(addCondition(addSort(orders, by("total", true)), paid), expected)
  })
})

describe("conditions", () => {
  const cases: [condition: Condition, sql: string][] = [
    [where("status", "=", ["paid"]), "status = 'paid'"],
    [where("name", "=", ["O'Brien; --"]), "name = 'O''Brien; --'"],
    [where("path", "=", ["C:\\it's"]), "path = E'C:\\\\it''s'"],
    [where("name", "=", [""]), "name = ''"],
    [where("name", "=", ["NULL"]), "name = 'NULL'"],
    [where("name", "=", [null]), "name IS NULL"],
    [where("name", "<>", [null]), "name IS NOT NULL"],
    [where("Full name", "IS NULL"), '"Full name" IS NULL'],
    [where('a"b', "IS NOT NULL"), '"a""b" IS NOT NULL'],
    [where("order", "<>", ["1"]), "\"order\" <> '1'"],
    [where("id", "=", ["42"], int4), "id = 42"],
    [where("id", ">=", ["-42"], int4), "id >= -42"],
    [where("total", "<", ["10.50"], numeric), "total < 10.50"],
    [where("total", "=", ["NaN"], numeric), "total = 'NaN'"],
    [where("id", "=", ["1 OR 1=1"], int4), "id = '1 OR 1=1'"],
    [where("ratio", "=", ["0.1"], float4), "ratio = '0.1'"],
    [where("vip", "=", ["t"], boolean), "vip = true"],
    [where("vip", "=", ["f"], boolean), "vip = false"],
    [where("name", "LIKE", ["%a_"]), "name LIKE '%a_'"],
    [where("id", "ILIKE", ["1"], int4), "id ILIKE '1'"],
    [where("id", "IN", ["1", "2"], int4), "id IN (1, 2)"],
    [where("status", "IN", ["a,b", "c)"]), "status IN ('a,b', 'c)')"],
    [where("status", "IN", [null]), "status IS NULL"],
    [where("status", "IN", ["a", null]), "status IN ('a') OR status IS NULL"],
    [raw("  total > :min -- a\n"), "total > :min"],
    [raw("a = 1;"), "a = 1"],
    [raw("a /* b"), "a"],
    [raw("a OR b"), "a OR b"],
    [raw("((a OR b))"), "a OR b"],
    [raw("a IS DISTINCT FROM b"), "a IS DISTINCT FROM b"],
    [raw("id IN (SELECT a FROM b LIMIT 1)"), "id IN (SELECT a FROM b LIMIT 1)"],
    [raw("tags[1] = $$;$$"), "tags[1] = $$;$$"],
  ]
  for (const [condition, sql] of cases) {
    test(sql, () => {
      const alone = addCondition("SELECT * FROM t", condition)
      assert.equal(alone, `SELECT * FROM t\nWHERE ${sql}`)
      assertOneStatement(alone)
      const second = addCondition("SELECT * FROM t WHERE x", condition)
      const isGroup = / OR /.test(sql.replace(/'[^']*'/g, ""))
      assert.equal(second, `SELECT * FROM t WHERE x\n  AND ${isGroup ? `(${sql})` : sql}`)
      assertOneStatement(second)
      assert.equal(removeCondition(alone, 0), "SELECT * FROM t")
      assert.equal(removeCondition(second, 1), "SELECT * FROM t WHERE x")
      assert.equal(removeCondition(second, 0), alone.replace("\n", " "))
    })
  }

  test("a raw condition with AND counts as several", () => {
    const sql = addCondition(orders, raw("a = 1 AND (b OR c)"))
    assert.equal(sql, "SELECT * FROM public.orders\nWHERE a = 1\n  AND (b OR c);")
    assert.deepEqual(readFilters(sql)?.conditions, [where("a", "=", ["1"]), raw("b OR c")])
    assert.equal(clearFilters(sql), orders)
  })

  const refused = [
    "",
    "-- a",
    "a) OR (b",
    "(a",
    "a]",
    "tags[1) OR (2]",
    "a = 'b",
    "a; DROP TABLE t",
    "a = 1 ORDER BY b",
    "a UNION SELECT 1",
    "WHERE a",
    "a AND",
    "OR a",
    "a, b",
    "a BETWEEN 1",
    "o.",
    "CASE WHEN a",
  ]
  for (const sql of refused) {
    test(`refuse ${JSON.stringify(sql)}`, () => {
      assert.throws(() => addCondition(orders, raw(sql)), RefusedError)
    })
  }

  const wrongValues: ColumnCondition[] = [
    where("a", "="),
    where("a", "=", ["1", "2"]),
    where("a", "<", [null]),
    where("a", "LIKE", [null]),
    where("a", "IN"),
    where("a", "IS NULL", ["1"]),
  ]
  for (const condition of wrongValues) {
    test(`refuse ${condition.operator} with ${JSON.stringify(condition.values)}`, () => {
      assert.throws(() => addCondition(orders, condition), RefusedError)
    })
  }
})

describe("sorts", () => {
  const cases: [sort: Sort, sql: string][] = [
    [by("total"), "total"],
    [by("Total", true), '"Total" DESC'],
    [{ ...by("total", true), nulls: "last" }, "total DESC NULLS LAST"],
    [{ ...by("nulls"), nulls: "first" }, "nulls NULLS FIRST"],
    [raw("lower(name) DESC -- a"), "lower(name) DESC"],
  ]
  for (const [sort, sql] of cases) {
    test(sql, () => {
      const alone = addSort(orders, sort)
      assert.equal(alone, `SELECT * FROM public.orders\nORDER BY ${sql};`)
      const second = addSort("SELECT * FROM t ORDER BY x", sort)
      assert.equal(second, `SELECT * FROM t ORDER BY x, ${sql}`)
      assert.equal(removeSort(alone, 0), orders)
      assert.equal(removeSort(second, 1), "SELECT * FROM t ORDER BY x")
      assert.equal(removeSort(second, 0), `SELECT * FROM t ORDER BY ${sql}`)
      assert.deepEqual(
        readFilters(second)?.sorts[1],
        sort.kind === "raw" ? raw("lower(name) DESC") : sort,
      )
    })
  }

  for (const sql of ["", "a,", "a LIMIT 1", "a; b", "f(a"]) {
    test(`refuse ${JSON.stringify(sql)}`, () => {
      assert.throws(() => addSort(orders, raw(sql)), RefusedError)
    })
  }
})

describe("removing gives the original text back", () => {
  const queries = [...inPlace, ...wrapped].map(([name, sql]) => [name, sql] as const)
  for (const [name, sql] of queries) {
    test(name, () => {
      const before = readFilters(sql) ?? assert.fail()
      const condition = before.conditions.length
      const sort = before.sorts.length
      for (const added of [paid, raw("x OR y"), raw("(x OR y)")]) {
        assert.equal(removeCondition(addCondition(sql, added), condition), sql)
      }
      assert.equal(removeSort(addSort(sql, by("total")), sort), sql)

      const both = addSort(addCondition(addCondition(sql, paid), raw("x OR y")), by("total"))
      assertOneStatement(both)
      const sortedOnly = removeCondition(removeCondition(both, condition), condition)
      assert.equal(removeSort(sortedOnly, sort), sql)
      const filteredOnly = removeSort(both, sort)
      assert.equal(removeCondition(removeCondition(filteredOnly, condition + 1), condition), sql)
      if (condition + sort === 0) assert.equal(clearFilters(both), sql)
    })
  }
})

describe("removeCondition", () => {
  const cases: [sql: string, index: number, expected: string][] = [
    ["SELECT * FROM t WHERE a AND b AND c", 0, "SELECT * FROM t WHERE b AND c"],
    ["SELECT * FROM t WHERE a AND b AND c", 1, "SELECT * FROM t WHERE a AND c"],
    ["SELECT * FROM t WHERE(a)AND(b)AND(c)", 0, "SELECT * FROM t WHERE(b)AND(c)"],
    ["SELECT * FROM t WHERE(a)AND b", 0, "SELECT * FROM t WHERE b"],
    ["SELECT * FROM t WHERE (a OR b) AND c", 1, "SELECT * FROM t WHERE a OR b"],
    ["SELECT * FROM t WHERE(a OR b)AND c", 1, "SELECT * FROM t WHERE a OR b"],
    [
      "SELECT * FROM t WHERE a -- b\n AND c ORDER BY d",
      1,
      "SELECT * FROM t WHERE a -- b\n  ORDER BY d",
    ],
    ["SELECT * FROM t -- a\nWHERE b;", 0, "SELECT * FROM t -- a\n;"],
    ["SELECT * FROM ( SELECT 1 -- a\n ) AS q WHERE b;", 0, "SELECT 1 -- a\n ;"],
  ]
  for (const [sql, index, expected] of cases) {
    test(`${index} of ${sql}`, () => {
      assert.equal(removeCondition(sql, index), expected)
      assertOneStatement(expected)
    })
  }
})

describe("replaceCondition and replaceSort", () => {
  const filtered = "SELECT * FROM t WHERE a = 1 AND b ORDER BY c, d;"
  const cases: [name: string, result: string, expected: string][] = [
    [
      "a condition",
      replaceCondition(filtered, 0, paid),
      "SELECT * FROM t WHERE status = 'paid' AND b ORDER BY c, d;",
    ],
    [
      "a condition by one with OR",
      replaceCondition(filtered, 1, raw("x OR y")),
      "SELECT * FROM t WHERE a = 1 AND (x OR y) ORDER BY c, d;",
    ],
    [
      "the only condition by one with OR",
      replaceCondition("SELECT * FROM t WHERE(a)", 0, raw("x OR y")),
      "SELECT * FROM t WHERE x OR y",
    ],
    [
      "the only condition by two",
      replaceCondition("SELECT * FROM t WHERE a", 0, raw("(x OR y) AND z")),
      "SELECT * FROM t WHERE (x OR y)\n  AND z",
    ],
    ["a sort", replaceSort(filtered, 0, by("c", true)), filtered.replace("c,", "c DESC,")],
    [
      "a sort of a wrapped query",
      replaceSort("SELECT * FROM (SELECT 1) AS q ORDER BY a", 0, by("a", true)),
      "SELECT * FROM (SELECT 1) AS q ORDER BY a DESC",
    ],
  ]
  for (const [name, result, expected] of cases) {
    test(name, () => {
      assert.equal(result, expected)
      assertOneStatement(result)
    })
  }

  test("an index that does not exist is a mistake of the caller", () => {
    assert.throws(() => replaceCondition(filtered, 2, paid), RangeError)
    assert.throws(() => removeCondition(orders, 0), RangeError)
    assert.throws(() => removeSort("SELECT 1", 0), RangeError)
  })
})

describe("readFilters", () => {
  const conditions: [sql: string, condition: Condition][] = [
    ["status = 'paid'", paid],
    ["o.STATUS='paid'", paid],
    ['"a""B" != \'x\'', where('a"B', "<>", ["x"])],
    ["index = 1", where("index", "=", ["1"])],
    ["a=-1.5", where("a", "=", ["-1.5"])],
    ["a = E'it\\'s \\\\n'", where("a", "=", ["it's \\n"])],
    ["vip = TRUE", where("vip", "=", ["t"])],
    ["a in ('b''c', -2)", where("a", "IN", ["b'c", "-2"])],
    ["a ilike '%x'", where("a", "ILIKE", ["%x"])],
    ["a IS NULL", where("a", "IS NULL")],
    ["a is /* b */ not null", where("a", "IS NOT NULL")],
    // Reading these as a column condition would lose something when it is written again.
    ["a = E'\\n'", raw("a = E'\\n'")],
    ["a = E'\\\\\\t'", raw("a = E'\\\\\\t'")],
    ["a = NULL", raw("a = NULL")],
    ["a = :min", raw("a = :min")],
    ["a = b", raw("a = b")],
    ["a = '1'::int", raw("a = '1'::int")],
    ["a = 'x'\n'y'", raw("a = 'x'\n'y'")],
    ["a = $$x$$", raw("a = $$x$$")],
    ["a = 0xff", raw("a = 0xff")],
    ["a + 1 = 2", raw("a + 1 = 2")],
    ["a LIKE 'x' ESCAPE '!'", raw("a LIKE 'x' ESCAPE '!'")],
    ["a NOT IN (1)", raw("a NOT IN (1)")],
    ["a IN (1, b)", raw("a IN (1, b)")],
    ["a IN (1) = b", raw("a IN (1) = b")],
    ['U&"a" = 1', raw('U&"a" = 1')],
    ["vip", raw("vip")],
    ["(a OR b)", raw("(a OR b)")],
  ]
  for (const [sql, condition] of conditions) {
    test(sql, () => {
      assert.deepEqual(readFilters(`SELECT * FROM t o WHERE ${sql}`)?.conditions, [condition])
    })
  }

  test("what the rewriter wrote is read back, in place and wrapped", () => {
    const added = [
      where("Status", "=", ["it's \\ here"]),
      where("a", "IN", ["1", "2"]),
      where("b", "IS NOT NULL"),
      raw("c OR d"),
    ]
    for (const base of [orders, "SELECT a, count(*) FROM t GROUP BY a;"]) {
      let sql = base
      for (const condition of added) sql = addCondition(sql, condition)
      sql = addSort(addSort(sql, by("a", true)), raw("lower(b)"))
      assert.deepEqual(readFilters(sql), {
        conditions: added,
        sorts: [by("a", true), raw("lower(b)")],
      })
      assert.equal(clearFilters(sql), base)
    }
  })

  test("the text of each condition is given as the query has it", () => {
    const sql = "SELECT * FROM t WHERE a  = 1 /* one */ AND (b OR c) AND d = '10' ORDER BY a"
    assert.deepEqual(conditionTexts(sql), ["a  = 1", "b OR c", "d = '10'"])
    assert.deepEqual(conditionTexts("SELECT * FROM t WHERE (a OR b);"), ["(a OR b)"])
    assert.deepEqual(conditionTexts("SELECT * FROM (SELECT 1) AS q WHERE a"), ["a"])
    for (const none of ["SELECT * FROM t", "SELECT a FROM t WHERE b GROUP BY a", "DELETE FROM t"]) {
      assert.deepEqual(conditionTexts(none), [])
    }
  })

  test("a condition alone has the text that a query gets", () => {
    assert.equal(conditionText(where("id", "=", ["42"], int4)), "id = 42")
    assert.equal(conditionText(where("My id", "IN", ["a", "b"])), `"My id" IN ('a', 'b')`)
    assert.equal(conditionText(raw("(a or b)")), "a or b")
    assert.equal(conditionText(raw("a and (b or c)")), "a AND (b or c)")
    assert.throws(() => conditionText(raw("a and")), RefusedError)
  })

  test("the clauses of a query that has to be wrapped are not filters", () => {
    const sql = "SELECT a FROM t WHERE b GROUP BY a ORDER BY a"
    assert.deepEqual(readFilters(sql), { conditions: [], sorts: [] })
    assert.equal(clearFilters(sql), sql)
  })

  const unfilterable = [
    "",
    "SELECT 1; SELECT 2",
    "UPDATE t SET a = 1",
    "SELECT * FROM t FOR UPDATE",
    "SELECT * INTO u FROM t",
    "SELECT (1",
    "WITH a AS (DELETE FROM t RETURNING *) SELECT * FROM a",
  ]
  for (const sql of unfilterable) {
    test(`refuse ${JSON.stringify(sql)}`, () => {
      assert.equal(readFilters(sql), null)
      assert.throws(() => addCondition(sql, paid), RefusedError)
      assert.throws(() => addSort(sql, by("a")), RefusedError)
      assert.throws(() => removeCondition(sql, 0), RefusedError)
      assert.equal(clearFilters(sql), sql)
    })
  }
})
