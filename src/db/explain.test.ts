import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { RefusedError } from "../core/index.ts"
import { explainCommands } from "../engines/postgresql/explain.ts"
import { PlanFormatError, type PlanNode, parseExplain, type QueryPlan } from "./explain.ts"

// Real output for the seed on Postgres 18, and for a table like `products` on Postgres 14.
const fixtures = new URL("../../test/fixtures/explain/", import.meta.url)

function parseOne(text: string): QueryPlan {
  const plans = parseExplain(text)
  assert.equal(plans.length, 1)
  return plans[0] as QueryPlan
}

function load(name: string): QueryPlan {
  return parseOne(readFileSync(new URL(`${name}.json`, fixtures), "utf8"))
}

function nodesOf(node: PlanNode): PlanNode[] {
  return [node, ...node.children.flatMap(nodesOf)]
}

function detail(node: PlanNode | undefined, name: string): string | undefined {
  return node?.details.find((candidate) => candidate.name === name)?.value
}

/** One line per node: what it is, its rows, loops, inclusive and exclusive time, and its flags. */
function draw(node: PlanNode, depth = 0): string[] {
  const ms = (value: number | null) => (value === null ? "-" : value.toFixed(3))
  const line = [
    node.subplan ? `${node.subplan}: ${node.type}` : node.type,
    node.index ? `using ${node.index}` : "",
    node.relation ? `on ${node.relation}` : "",
    `| ${node.estimatedRows} > ${node.actualRows ?? "-"} x${node.loops ?? "-"}`,
    `| ${ms(node.inclusiveMs)} ${ms(node.exclusiveMs)}`,
    node.slowest ? "slowest" : "",
    node.misestimate ?? "",
  ]
  return [
    "  ".repeat(depth) + line.filter((part) => part !== "").join(" "),
    ...node.children.flatMap((child) => draw(child, depth + 1)),
  ]
}

/** A node as the server writes it, for the cases that are hard to get from a real table. */
function node(type: string, properties: object, ...children: object[]): object {
  return {
    "Node Type": type,
    "Startup Cost": 0,
    "Total Cost": 1,
    "Plan Rows": 1,
    "Plan Width": 8,
    "Actual Rows": 1,
    "Actual Loops": 1,
    "Actual Total Time": 0,
    ...properties,
    Plans: children,
  }
}

function parsePlan(plan: object): PlanNode[] {
  return nodesOf(parseOne(JSON.stringify([{ Plan: plan }])).root)
}

describe("parseExplain on real plans", () => {
  const cases: [name: string, tree: string[]][] = [
    ["seq-scan", ["Seq Scan on products | 31 > 30 x1 | 0.146 0.146 slowest"]],
    ["index-scan", ["Index Scan using orders_pkey on orders | 1 > 1 x1 | 0.066 0.066 slowest"]],
    [
      "hash-join",
      [
        "Hash Join | 7125 > 7000 x1 | 4.436 1.047",
        "  Seq Scan on orders | 7125 > 7000 x1 | 2.424 2.424 slowest",
        "  Hash | 2000 > 2000 x1 | 0.965 0.265",
        "    Seq Scan on customers | 2000 > 2000 x1 | 0.700 0.700",
      ],
    ],
    [
      // The server gives 0.036 ms and 0.004 ms for each of the 5 loops.
      "nested-loop",
      [
        "Nested Loop | 50 > 50 x1 | 0.213 0.017",
        "  Index Scan using customers_pkey on customers | 5 > 5 x1 | 0.016 0.016",
        "  Bitmap Heap Scan on orders | 10 > 10 x5 | 0.180 0.160 slowest",
        "    Bitmap Index Scan using orders_customer_id_idx | 10 > 10 x5 | 0.020 0.020",
      ],
    ],
    [
      "sort",
      [
        "Sort | 250 > 10000 x1 | 5.101 1.964 under",
        "  Seq Scan on order_items | 250 > 10000 x1 | 3.137 3.137 slowest under",
      ],
    ],
    [
      // Both CTE Scans made the CTE advance, so both give it a part of their time.
      "cte",
      [
        "CTE Scan | 661 > 400 x1 | 2.421 0.000",
        "  CTE paid: Aggregate | 1982 > 750 x1 | 2.219 1.122 slowest",
        "    Seq Scan on orders | 7500 > 7500 x1 | 1.097 1.097",
        "  InitPlan 2: Aggregate | 1 > 1 x1 | 0.283 0.042",
        "    CTE Scan | 1982 > 750 x1 | 0.241 0.160",
      ],
    ],
    [
      // Listed under the Sort, but it ran inside the scan whose filter needs it.
      "init-plan",
      [
        "Sort | 13 > 21 x1 | 0.066 0.044 slowest",
        "  InitPlan 1: Aggregate | 1 > 1 x1 | 0.012 0.010",
        "    Seq Scan on products | 40 > 40 x1 | 0.002 0.002",
        "  Seq Scan on products | 13 > 21 x1 | 0.022 0.010",
      ],
    ],
    [
      "init-plan-14",
      [
        "Sort | 1667 > 2499 x1 | 2.164 1.463 slowest",
        "  InitPlan 1 (returns $0): Aggregate | 1 > 1 x1 | 0.431 0.247",
        "    Seq Scan on products | 5000 > 5000 x1 | 0.184 0.184",
        "  Seq Scan on products | 1667 > 2499 x1 | 0.701 0.270",
      ],
    ],
    [
      // Below a Gather the time is that of an average process. The Gather ran the InitPlan.
      "parallel",
      [
        "Aggregate | 1 > 1 x1 | 88.375 0.092",
        "  InitPlan 1: Aggregate | 1 > 1 x1 | 40.731 0.011",
        "    Gather | 2 > 3 x1 | 40.720 3.038",
        "      Aggregate | 1 > 1 x3 | 37.682 15.026",
        "        Seq Scan on events | 416667 > 333333.33 x3 | 22.656 22.656",
        "  Gather | 2 > 3 x1 | 88.283 5.337",
        "    Aggregate | 1 > 1 x3 | 42.215 5.684",
        "      Seq Scan on events | 138889 > 166666.67 x3 | 36.531 36.531 slowest",
      ],
    ],
    [
      // The scan stopped because of the limit: expecting 1,000,000 rows was right.
      "limit",
      [
        "Limit | 10 > 10 x1 | 0.237 0.002",
        "  Seq Scan on events | 1000000 > 10 x1 | 0.235 0.235 slowest",
      ],
    ],
    [
      // The server ran the DELETE last and left it out of the 2.100 ms of the root.
      "unread-write",
      [
        "Aggregate | 1 > 1 x1 | 2.480 0.635",
        "  CTE gone: ModifyTable on order_line_returns | 50 > 50 x1 | 0.380 0.073",
        "    Seq Scan on order_line_returns | 50 > 50 x1 | 0.307 0.307",
        "  Index Only Scan using orders_customer_id_idx on orders | 20000 > 20000 x1 | 1.465 1.465 slowest",
      ],
    ],
    [
      "never-executed",
      [
        "Index Scan using products_pkey on products | 1 > 0 x1 | 0.002 0.002 slowest",
        "  SubPlan 1: Index Only Scan using orders_customer_id_idx on orders | 10 > 0 x0 | 0.000 0.000",
      ],
    ],
    ["plain", ["Sort | 7500 > - x- | - -", "  Seq Scan on orders | 7500 > - x- | - -"]],
  ]
  for (const [name, tree] of cases) {
    test(name, () => assert.deepEqual(draw(load(name).root), tree))
  }

  test("every fixture is tested", () => {
    const files = readdirSync(fixtures).map((file) => file.replace(".json", ""))
    assert.deepEqual(files.sort(), cases.map(([name]) => name).sort())
  })

  for (const [name] of cases.filter(([name]) => name !== "plain")) {
    test(`${name}: exclusive times add up to the time of the root`, () => {
      const { root } = load(name)
      const total = nodesOf(root).reduce((sum, each) => sum + (each.exclusiveMs ?? 0), 0)
      assert.ok(Math.abs(total - (root.inclusiveMs ?? 0)) < 1e-6, `${total}`)
    })
  }

  test("nodes are numbered from top to bottom", () => {
    const ids = nodesOf(load("parallel").root).map(({ id }) => id)
    assert.deepEqual(ids, [0, 1, 2, 3, 4, 5, 6, 7])
  })

  test("other properties are kept as text", () => {
    const [sort, scan] = nodesOf(load("sort").root)
    assert.equal(detail(sort, "Sort Key"), "line_total DESC")
    assert.equal(detail(sort, "Sort Method"), "quicksort")
    assert.equal(detail(scan, "Filter"), "((quantity * 2) = 4)")
    assert.match(detail(scan, "Shared Hit Blocks") ?? "", /^\d+$/)
    assert.equal(detail(scan, "Parallel Aware"), "false")
    assert.equal(detail(scan, "Relation Name"), undefined)
    assert.equal(scan?.alias, "order_items")
  })

  test("the query has its costs and times", () => {
    const analyzed = load("sort")
    assert.equal(analyzed.executionMs, 5.397)
    assert.ok((analyzed.planningMs ?? 0) > 0)
    assert.equal(detail(analyzed.root, "Plans"), undefined)
    assert.ok(analyzed.details.some(({ name }) => name === "Triggers"))
    const plain = load("plain")
    assert.equal(plain.executionMs, null)
    assert.ok(plain.root.startupCost > 0 && plain.root.totalCost >= plain.root.startupCost)
  })
})

describe("misestimates", () => {
  const cases: [estimated: number, actual: number, expected: string | null][] = [
    [10, 100, null],
    [10, 101, "under"],
    [100, 10, null],
    [101, 10, "over"],
    [10, 0, null],
    [11, 0, "over"],
    // The planner rounds up to one row.
    [1, 0.01, null],
  ]
  for (const [estimated, actual, expected] of cases) {
    test(`${estimated} expected, ${actual} found: ${expected}`, () => {
      const [root] = parsePlan(node("Result", { "Plan Rows": estimated, "Actual Rows": actual }))
      assert.equal(root?.misestimate, expected)
    })
  }

  test("a BitmapAnd has no row count", () => {
    assert.equal(
      parsePlan(node("BitmapAnd", { "Plan Rows": 500, "Actual Rows": 0 }))[0]?.misestimate,
      null,
    )
  })

  const wrong = { "Plan Rows": 5000, "Actual Rows": 10 }
  const limit = { "Plan Rows": 10, "Actual Rows": 10 }

  test("a limit does not excuse what is below a sort", () => {
    const sort = node("Sort", wrong, node("Seq Scan", wrong))
    const flags = parsePlan(node("Limit", limit, sort)).map((each) => each.misestimate)
    assert.deepEqual(flags, [null, null, "over"])
  })

  test("a limit that was not reached excuses nothing", () => {
    const plan = node("Limit", { "Plan Rows": 500, "Actual Rows": 10 }, node("Seq Scan", wrong))
    assert.deepEqual(
      parsePlan(plan).map((each) => each.misestimate),
      ["over", "over"],
    )
  })
})

describe("times", () => {
  test("a loop count that magnifies rounding never gives a negative time", () => {
    const inner = node("Index Scan", { "Actual Loops": 100_000, "Actual Total Time": 0.001 })
    const [root, scan] = parsePlan(node("Nested Loop", { "Actual Total Time": 80 }, inner))
    assert.equal(root?.exclusiveMs, 0)
    assert.equal(scan?.exclusiveMs, 100)
  })

  test("a SubPlan counts in the node that holds it", () => {
    const subplan = node("Result", {
      "Parent Relationship": "SubPlan",
      "Subplan Name": "SubPlan 1",
      "Actual Loops": 10,
      "Actual Total Time": 0.5,
    })
    const [root] = parsePlan(node("Seq Scan", { "Actual Total Time": 8 }, subplan))
    assert.equal(root?.exclusiveMs, 3)
  })

  test("an InitPlan nobody mentions counts where there is enough time for it", () => {
    const initPlan = node("Result", {
      "Parent Relationship": "InitPlan",
      "Subplan Name": "InitPlan 1",
      "Actual Total Time": 6,
    })
    const scan = node("Seq Scan", { "Actual Total Time": 9 })
    const nodes = parsePlan(node("Sort", { "Actual Total Time": 10 }, initPlan, scan))
    assert.deepEqual(
      nodes.map((each) => each.exclusiveMs),
      [1, 6, 3],
    )
  })

  test("$1 is not mistaken for $10", () => {
    const initPlan = node("Result", {
      "Parent Relationship": "InitPlan",
      "Subplan Name": "InitPlan 1 (returns $1)",
      "Actual Total Time": 2,
    })
    const other = node("Seq Scan", { "Actual Total Time": 5, Filter: "(a = $10)" })
    const user = node("Seq Scan", { "Actual Total Time": 3, Filter: "(a = $1)" })
    const nodes = parsePlan(node("Append", { "Actual Total Time": 8 }, initPlan, other, user))
    assert.deepEqual(
      nodes.map((each) => each.exclusiveMs),
      [0, 2, 5, 1],
    )
  })

  test("ANALYZE without TIMING has rows but no time", () => {
    const [root] = parsePlan(node("Result", { "Actual Total Time": undefined }))
    assert.equal(root?.actualRows, 1)
    assert.equal(root?.inclusiveMs, null)
    assert.equal(root?.exclusiveMs, null)
    assert.equal(root?.slowest, false)
  })
})

describe("output that is not one plan", () => {
  test("a rule can give several queries, or none", () => {
    const query = { Plan: node("Result", {}) }
    assert.equal(parseExplain(JSON.stringify([query, "Notify", query])).length, 2)
    assert.deepEqual(parseExplain("[]"), [])
  })

  const plan = (properties: object) => JSON.stringify([{ Plan: node("Result", properties) }])
  const cases: [name: string, text: string, reason: RegExp][] = [
    ["nothing", "", /not valid JSON/],
    ["a plan as text", "Seq Scan on orders  (cost=0.00..1.00 rows=1 width=4)", /not valid JSON/],
    ["a truncated plan", '[{"Plan": {"Node Type": "Seq Scan"', /not valid JSON/],
    ["an object", "{}", /not a list/],
    ["null", "null", /not a list/],
    ["a list of numbers", "[1]", /a query is missing or is not an object/],
    ["a query without a plan", "[{}]", /Plan is missing/],
    ["a node without a type", plan({ "Node Type": undefined }), /no Node Type/],
    ["a node without a cost", plan({ "Total Cost": undefined }), /no Total Cost/],
    ["a node without its rows", plan({ "Actual Rows": undefined }), /no Actual Rows/],
    ["a cost that is a text", plan({ "Total Cost": "1" }), /Total Cost is not a number/],
    ["a relation that is a number", plan({ "Relation Name": 1 }), /Relation Name is not a text/],
    [
      "a child that is null",
      JSON.stringify([{ Plan: { ...node("Sort", {}), Plans: [null] } }]),
      /a node below Sort is missing/,
    ],
    [
      "children in an object",
      JSON.stringify([{ Plan: { ...node("Sort", {}), Plans: {} } }]),
      /Plans of Sort is not a list/,
    ],
  ]
  for (const [name, text, reason] of cases) {
    test(`${name} is refused`, () => {
      assert.throws(
        () => parseExplain(text),
        (error) => error instanceof PlanFormatError && reason.test(error.message),
      )
    })
  }
})

describe("explainCommands", () => {
  const idle = { analyze: true, transactionState: "idle" } as const

  test("a plain EXPLAIN runs nothing, so there is nothing to undo", () => {
    assert.deepEqual(explainCommands("DELETE FROM t", { ...idle, analyze: false }), {
      before: null,
      explain: "EXPLAIN (FORMAT JSON) DELETE FROM t",
      after: null,
    })
  })

  for (const sql of [
    "DELETE FROM t",
    "WITH d AS (DELETE FROM t RETURNING *) TABLE d",
    "SELECT f()",
  ]) {
    test(`ANALYZE of ${sql} is rolled back`, () => {
      assert.deepEqual(explainCommands(sql, idle), {
        before: "BEGIN",
        explain: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`,
        after: "ROLLBACK",
      })
    })
  }

  for (const transactionState of ["in-transaction", "failed"] as const) {
    test(`the transaction of the user is kept when it is ${transactionState}`, () => {
      const { before, after } = explainCommands("DELETE FROM t", { ...idle, transactionState })
      assert.equal(before, "SAVEPOINT postuisql_explain")
      assert.equal(
        after,
        "ROLLBACK TO SAVEPOINT postuisql_explain; RELEASE SAVEPOINT postuisql_explain",
      )
    })
  }

  test("the semicolon and the comments around are left out", () => {
    const { explain } = explainCommands("-- all\n(SELECT ';' -- one\n, $1); -- end", idle)
    assert.equal(explain, "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) (SELECT ';' -- one\n, $1)")
  })

  const refused: [sql: string, reason: RegExp][] = [
    ["", /no statement to explain/],
    [" -- nothing\n;", /no statement to explain/],
    ["SELECT 1; DELETE FROM t", /Only one statement/],
    ["explain analyze SELECT 1", /EXPLAIN already/],
  ]
  for (const [sql, reason] of refused) {
    test(`${JSON.stringify(sql)} is refused`, () => {
      assert.throws(
        () => explainCommands(sql, idle),
        (error) => error instanceof RefusedError && reason.test(error.message),
      )
    })
  }
})
