// The plans of MySQL, as 8.4 and 9 wrote them. `test/engines/mysql/explain-native.test.ts` runs this file
// again as a native executable, and `explain.int.test.ts` asks real servers.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { errorOf, same } from "../../../test/helpers/connection.ts"
import { nodeOf, nodesOf, outlineOf, rounded } from "../../../test/helpers/plans.ts"
import "../../../test/helpers/whole-runtime.ts"
import { RefusedError } from "../../core/errors.ts"
import { computedField, createShopDatabase, FakeConnection } from "../../core/fakes/index.ts"
import type { PlanNode } from "../../core/plan.ts"
import type { ResultSet, Row } from "../../core/result.ts"
import { readPlan } from "./explain.ts"
import { hasNoTree, readTable, readTree } from "./explain-tree.ts"
import { PlanFormatError, planOf } from "./plan-steps.ts"

class OldServer extends FakeConnection {
  override readonly server = { version: "5.7.44", versionNumber: 50_744, encrypted: false }
}

const read = (text: string): PlanNode => planOf(readTree(text))

const sorted = `-> Limit: 5 row(s)  (actual time=0.171..0.171 rows=5 loops=1)
    -> Sort: o.total DESC, limit input to 5 row(s) per chunk  (actual time=0.17..0.171 rows=5 loops=1)
        -> Stream results  (cost=22.2 rows=50) (actual time=0.0521..0.0987 rows=50 loops=1)
            -> Nested loop inner join  (cost=22.2 rows=50) (actual time=0.0407..0.0837 rows=50 loops=1)
                -> Index lookup on c using customers_city (city = 'city 1')  (cost=4.75 rows=25) (actual time=0.0239..0.0316 rows=25 loops=1)
                -> Index lookup on o using orders_customer (customer_id = c.id)  (cost=0.5..0.508 rows=2) (actual time=0.00156..0.00173 rows=2 loops=25)
`

describe("a tree", () => {
  test("has the steps of MySQL, with their figures apart from their text", () => {
    const root = read(sorted)
    assert.equal(
      outlineOf(root),
      [
        "Limit: 5 row(s)",
        "  Sort: o.total DESC, limit input to 5 row(s) per chunk",
        "    Stream results",
        "      Nested loop inner join",
        "        Index lookup on c using customers_city (city = 'city 1')",
        "        Index lookup on o using orders_customer (customer_id = c.id)",
      ].join("\n"),
    )
    const nodes = nodesOf(root)
    same(
      nodes.map(({ id }) => id),
      [0, 1, 2, 3, 4, 5],
    )
    same(
      nodes.map(({ type }) => type),
      ["Limit", "Sort", "Stream results", "Nested loop inner join", "Index lookup", "Index lookup"],
    )
    const lookup = nodeOf(root, "Index lookup on o")
    same([lookup.startupCost, lookup.totalCost], [0.5, 0.508])
    same([lookup.estimatedRows, lookup.actualRows, lookup.loops], [2, 2, 25])
    same(lookup.details, [{ name: "Step", value: lookup.label }])
  })

  test("counts the time of every loop, and what is of each step alone", () => {
    const root = read(sorted)
    const join = nodeOf(root, "Nested loop")
    same(
      [rounded(join.inclusiveMs), rounded(join.children.at(1)?.inclusiveMs ?? null)],
      [0.0837, 0.04325],
    )
    assert.equal(rounded(join.exclusiveMs), 0.00885)
    same(
      nodesOf(root).flatMap(({ slowest, type }) => (slowest ? [type] : [])),
      ["Sort"],
    )
  })

  test("gives a step without a cost the one of those below", () => {
    const planned = sorted.replace(/ {1,2}\(actual[^)]*\)/g, "")
    const root = read(planned)
    same([root.totalCost, root.startupCost, root.estimatedRows], [22.2, null, null])
    for (const node of nodesOf(root)) {
      same([node.inclusiveMs, node.exclusiveMs, node.loops], [null, null, null])
      same([node.actualRows, node.slowest, node.misestimate], [null, false, null])
    }
  })

  test("reads numbers with a power of ten", () => {
    const root = read(
      "-> Inner hash join (no condition)  (cost=100e+6 rows=1e+9) (actual time=333e-6..1.5e+3 rows=2.64e+6 loops=1)",
    )
    same(
      [root.totalCost, root.estimatedRows, root.inclusiveMs, root.actualRows],
      [100_000_000, 1_000_000_000, 1500, 2_640_000],
    )
  })

  test("puts the sub-queries of the columns below the root, whose time leaves them out", () => {
    const root = read(`-> Filter: (c.id < 10)  (cost=2 rows=9) (actual time=0.1..0.3 rows=9 loops=1)
    -> Index scan on c using PRIMARY  (cost=2 rows=9) (actual time=0.1..0.2 rows=9 loops=1)
-> Select #2 (subquery in projection; dependent)
    -> Aggregate: count(0)  (cost=0.65 rows=1) (actual time=0.4..0.5 rows=1 loops=9)
        -> Table scan on o  (cost=0.45 rows=2) (actual time=0.1..0.2 rows=2 loops=9)
`)
    same(
      root.children.map(({ type, subplan }) => [type, subplan]),
      [
        ["Index scan", null],
        ["Select #2", "Select #2"],
      ],
    )
    same(
      [root, ...root.children].map((node) => [
        rounded(node.inclusiveMs),
        rounded(node.exclusiveMs),
        rounded(node.totalCost),
      ]),
      [
        [4.8, 0.1, 2.65],
        [0.2, 0.2, 2],
        [4.5, 0, 0.65],
      ],
    )
  })

  test("tells what never ran", () => {
    const root =
      read(`-> Nested loop inner join  (cost=0.7 rows=1) (actual time=0.01..0.01 rows=0 loops=1)
    -> Hash
        -> Table scan on b  (cost=1 rows=100) (never executed)
    -> Single-row covering index lookup on a using PRIMARY (id=b.id)  (cost=0.35 rows=1) (never executed)
`)
    const [join, ...others] = nodesOf(root)
    assert.equal(join?.loops, 1)
    for (const node of others) {
      same([node.loops, node.inclusiveMs, node.misestimate], [0, 0, null])
    }
  })

  test("keeps names that look like figures or that hold a line break", () => {
    const root = read(
      "-> Filter: (`c\n    d` > 3)  (cost=0.35 rows=1)\n    -> Table scan on odd  (cost=1 rows=2)  (cost=0.25 rows=7)\n",
    )
    assert.equal(outlineOf(root), "Filter: (`c\n    d` > 3)\n  Table scan on odd  (cost=1 rows=2)")
    same([root.totalCost, root.children.at(0)?.estimatedRows], [0.35, 7])
  })

  test("is refused when it is not one", () => {
    for (const text of ["", "{}", "    -> Table scan on a"]) {
      assert.throws(() => read(text), PlanFormatError, text)
    }
  })
})

describe("an estimate that was wrong", () => {
  const wrong = (root: PlanNode) => nodesOf(root).map(({ misestimate }) => misestimate)
  const scan = (below: number) =>
    `-> Table scan on a  (cost=1 rows=1000) (actual time=0..1 rows=${below} loops=1)`

  test("is told when it is by more than ten times", () => {
    same(wrong(read(scan(100))), [null])
    same(wrong(read(scan(99))), ["over"])
    same(wrong(read(scan(10_001))), ["under"])
  })

  test("is not told of what a limit stopped", () => {
    const limited = (rows: number, step: string) =>
      `-> Limit: 3 row(s)  (cost=1 rows=3) (actual time=0..1 rows=${rows} loops=1)\n    ${step}`
    same(wrong(read(limited(3, scan(3)))), [null, null])
    // The table had no more rows.
    same(wrong(read(limited(2, scan(2)))), [null, "over"])
    const all = `-> Sort: a.b  (actual time=0..1 rows=3 loops=1)\n        ${scan(5)}`
    same(wrong(read(limited(3, all))), [null, null, "over"])
  })
})

describe("a write without a tree", () => {
  const columns = [
    ...["id", "select_type", "table", "partitions", "type", "possible_keys", "key", "key_len"],
    ...["ref", "rows", "filtered", "Extra"],
  ]
  const answer = (...rows: readonly Row[]): ResultSet => ({
    fields: columns.map((name) => computedField(name, 25)),
    rows,
    command: "EXPLAIN",
    rowCount: rows.length,
    notices: [],
  })

  test("is known by its answer", () => {
    assert.ok(hasNoTree("-> <not executable by iterator executor>\n"))
    assert.ok(!hasNoTree("-> Table scan on a  (cost=1 rows=1)\n"))
  })

  test("has how its rows are found, then its sub-queries", () => {
    const index = "PRIMARY"
    const root = planOf(
      readTable(
        answer(
          [
            "1",
            "UPDATE",
            "orders",
            null,
            "range",
            index,
            index,
            "4",
            "const",
            "49",
            "100.00",
            "Using where",
          ],
          [
            "2",
            "DEPENDENT SUBQUERY",
            "c",
            null,
            "eq_ref",
            index,
            index,
            "4",
            "orders.id",
            "1",
            "100.00",
            "Using index",
          ],
          [
            "2",
            "DEPENDENT SUBQUERY",
            "d",
            null,
            "ALL",
            null,
            null,
            null,
            null,
            "7",
            "100.00",
            null,
          ],
        ),
        "Update",
      ),
    )
    assert.equal(
      outlineOf(root),
      [
        "Update orders",
        "  Index range scan on orders using PRIMARY",
        "  Select #2 (dependent subquery)",
        "    Single-row covering index lookup on c using PRIMARY",
        "    Table scan on d",
      ].join("\n"),
    )
    same(
      nodesOf(root).map(({ estimatedRows }) => estimatedRows),
      [null, 49, null, 1, 7],
    )
    for (const node of nodesOf(root)) {
      same([node.totalCost, node.inclusiveMs, node.loops], [null, null, null])
    }
    const range = nodeOf(root, "Index range scan")
    same([range.alias, range.index], ["orders", "PRIMARY"])
    same(
      range.details.map(({ name, value }) => `${name}=${value}`),
      [
        "type=range",
        "possible_keys=PRIMARY",
        "key_len=4",
        "ref=const",
        "filtered=100.00",
        "Extra=Using where",
      ],
    )
  })

  test("says why it reads no table", () => {
    const none: Row = [null, null, null]
    const nothing: Row = ["1", "DELETE", ...none, ...none, ...none, "Impossible WHERE"]
    assert.equal(
      outlineOf(planOf(readTable(answer(nothing), "Delete from"))),
      "Delete from\n  Impossible WHERE",
    )
    assert.throws(() => readTable(answer(), "Update"), PlanFormatError)
  })
})

test("a server that is too old is told, and is not asked", async () => {
  const connection = new OldServer(createShopDatabase(), {
    host: "localhost",
    port: 3306,
    database: "shop",
    user: "root",
    sslMode: "disable",
    sslRootCert: null,
    readOnly: false,
  })
  const error = await errorOf(readPlan(connection, "SELECT 1", { analyze: false }))
  assert.ok(error instanceof RefusedError, String(error))
  assert.match(error.message, /^This server is MySQL 5\.7\.44, and PostuiSQL reads the plans of/)
  same(connection.statements, [])
})
