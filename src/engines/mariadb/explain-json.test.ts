// The plans of MariaDB, as 10.6, 10.11 and 11 wrote them. `test/engines/mysql/explain-native.test.ts` runs
// this file again as a native executable, and `explain.int.test.ts` of MySQL asks real servers.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { same } from "../../../test/helpers/connection.ts"
import { nodeOf, nodesOf, outlineOf, rounded } from "../../../test/helpers/plans.ts"
import "../../../test/helpers/whole-runtime.ts"
import type { QueryPlan } from "../../core/plan.ts"
import type { PlannedKind } from "../mysql/explain-run.ts"
import { PlanFormatError } from "../mysql/plan-steps.ts"
import { readJson } from "./explain-json.ts"

function read(text: string, kind: PlannedKind = "select", limited = false): QueryPlan {
  return readJson(text, { kind, limited })
}

/** A table that was measured, in the form of MariaDB 11. */
const table = (name: string, more: string) =>
  `"table": {"table_name": "${name}", "access_type": "ALL", "loops": 1, ${more}, "filtered": 100}`

const sorted = `{
  "query_optimization": {"r_total_time_ms": 0.25},
  "query_block": {
    "select_id": 1, "cost": 0.103, "r_loops": 1, "r_total_time_ms": 0.172,
    "filesort": {
      "sort_key": "o.total desc", "r_loops": 1, "r_total_time_ms": 0.021, "r_limit": 5,
      "r_output_rows": 6,
      "temporary_table": {
        "nested_loop": [
          {"table": {
            "table_name": "c", "access_type": "ref", "possible_keys": ["PRIMARY", "customers_city"],
            "key": "customers_city", "key_length": "203", "used_key_parts": ["city"],
            "ref": ["const"], "loops": 1, "r_loops": 1, "rows": 25, "r_index_rows": 25, "r_rows": 25,
            "cost": 0.029, "r_table_time_ms": 0.026, "r_other_time_ms": 0.058,
            "r_engine_stats": {"pages_accessed": 52}, "filtered": 100, "r_filtered": 100,
            "index_condition": "c.city = 'city 1'"
          }},
          {"table": {
            "table_name": "o", "access_type": "ref", "key": "orders_customer", "loops": 25,
            "r_loops": 25, "rows": 2, "r_rows": 2, "cost": 0.074, "r_table_time_ms": 0.033,
            "r_other_time_ms": 0.021, "filtered": 100, "using_index": true
          }}
        ]
      }
    }
  }
}`

describe("the JSON of MariaDB", () => {
  test("is a tree of the steps, with their figures", () => {
    const plan = read(sorted)
    const { root } = plan
    assert.equal(
      outlineOf(root),
      [
        "Select #1",
        "  Sort: o.total desc",
        "    Temporary table",
        "      Nested loop",
        "        Index lookup on c using customers_city",
        "        Covering index lookup on o using orders_customer",
      ].join("\n"),
    )
    same([plan.planningMs, plan.executionMs], [0.25, 0.172])
    same(
      nodesOf(root).map(({ id }) => id),
      [0, 1, 2, 3, 4, 5],
    )
    same(
      nodesOf(root).map(({ inclusiveMs }) => rounded(inclusiveMs)),
      [0.172, 0.159, 0.138, 0.138, 0.084, 0.054],
    )
    same(
      nodesOf(root).map(({ exclusiveMs }) => rounded(exclusiveMs)),
      [0.013, 0.021, 0, 0, 0.084, 0.054],
    )
    assert.ok(nodeOf(root, "Index lookup on c").slowest)
    same(
      nodesOf(root).map(({ totalCost }) => rounded(totalCost)),
      [0.103, 0.103, 0.103, 0.103, 0.029, 0.074],
    )
    const lookup = nodeOf(root, "Index lookup on c")
    same([lookup.alias, lookup.index, lookup.type], ["c", "customers_city", "Index lookup"])
    same([lookup.estimatedRows, lookup.actualRows, lookup.loops], [25, 25, 1])
  })

  test("keeps every other property as a detail", () => {
    const { root } = read(sorted)
    const details = (start: string) =>
      nodeOf(root, start).details.map(({ name, value }) => `${name}=${value}`)
    same(details("Sort"), ["sort_key=o.total desc", "r_limit=5", "r_output_rows=6"])
    same(details("Index lookup on c"), [
      "access_type=ref",
      "possible_keys=PRIMARY, customers_city",
      "key_length=203",
      "used_key_parts=city",
      "ref=const",
      "loops=1",
      "r_index_rows=25",
      "r_table_time_ms=0.026",
      "r_other_time_ms=0.058",
      `r_engine_stats={"pages_accessed":52}`,
      "filtered=100",
      "r_filtered=100",
      "index_condition=c.city = 'city 1'",
    ])
  })

  test("has no cost before MariaDB 11, and no time when it was only planned", () => {
    const plan = read(
      `{"query_block": {"select_id": 1, "nested_loop": [{"table": {"table_name": "a", "access_type": "ALL", "rows": 7, "filtered": 100}}]}}`,
    )
    same([plan.planningMs, plan.executionMs], [null, null])
    assert.equal(outlineOf(plan.root), "Select #1\n  Table scan on a")
    for (const node of nodesOf(plan.root)) {
      same([node.totalCost, node.inclusiveMs, node.exclusiveMs], [null, null, null])
      same([node.loops, node.actualRows, node.slowest], [null, null, false])
    }
  })

  test("keeps every table of a join that repeats the same key", () => {
    // MariaDB 10.6, where a parser of JSON would only see `o` and `d`.
    const { root } = read(`{"query_block": {"select_id": 1,
      ${table("c", '"rows": 25')}, ${table("o", '"rows": 1')},
      "block-nl-join": {${table("b", '"rows": 3')}, "join_type": "BNL", "attached_condition": "b.x = \\"table\\": {"},
      "block-nl-join": {${table("d", '"rows": 4')}, "join_type": "BNLH"}
    }}`)
    assert.equal(
      outlineOf(root),
      [
        "Select #1",
        "  Nested loop",
        "    Table scan on c",
        "    Table scan on o",
        "    Block nested loop",
        "      Table scan on b",
        "    Hash join",
        "      Table scan on d",
      ].join("\n"),
    )
    const join = nodeOf(root, "Block nested loop")
    assert.equal(
      join.details.find(({ name }) => name === "attached_condition")?.value,
      `b.x = "table": {`,
    )
  })

  test("has the sub-queries, and the tables made of a query", () => {
    const { root } = read(`{"query_block": {"select_id": 1, "r_loops": 1, "r_total_time_ms": 10,
      "nested_loop": [{"table": {
        "table_name": "<derived2>", "access_type": "ALL", "r_loops": 1, "rows": 20, "r_rows": 20,
        "cost": 1, "r_table_time_ms": 0.5, "r_other_time_ms": 0.5,
        "materialized": {"query_block": {"select_id": 2, "r_loops": 1, "r_total_time_ms": 3,
          "nested_loop": [{${table("a", '"rows": 5, "cost": 4, "r_loops": 1, "r_rows": 5')}}]}}}}],
      "subqueries": [
        {"subquery_cache": {"r_loops": 9, "r_hit_ratio": 0, "query_block": {
          "select_id": 3, "r_loops": 9, "r_total_time_ms": 5, "table": {"message": "No tables used"}}}},
        {"materialization": {"r_strategy": "undefined", "query_block": {"select_id": 4, ${table("b", '"rows": 1')}}}}
      ]}}`)
    assert.equal(
      outlineOf(root),
      [
        "Select #1",
        "  Table scan on <derived2>",
        "    Materialize",
        "      Select #2",
        "        Table scan on a",
        "  Subquery cache",
        "    Select #3",
        "      No tables used",
        "  Materialize",
        "    Select #4",
        "      Table scan on b",
      ].join("\n"),
    )
    const derived = nodeOf(root, "Table scan on <derived2>")
    // The server leaves the time and the cost of making a table out of those of reading it.
    same(
      [derived.alias, derived.inclusiveMs, derived.exclusiveMs, derived.totalCost],
      [null, 4, 1, 5],
    )
    same([root.inclusiveMs, root.exclusiveMs], [10, 1])
    assert.equal(nodeOf(root, "Select #3").subplan, "Select #3")
    assert.equal(nodeOf(root, "Select #1").subplan, null)
  })

  test("shows a union without the query that holds it, and never as what never ran", () => {
    const { root } = read(`{"query_block": {"union_result": {
      "table_name": "<union1,2>", "access_type": "ALL", "r_loops": 0, "r_rows": null,
      "query_specifications": [
        {"query_block": {"select_id": 1, "r_loops": 1, "r_total_time_ms": 1, ${table("a", '"rows": 1, "r_loops": 1, "r_rows": 1')}}},
        {"query_block": {"select_id": 2, "operation": "UNION", "r_loops": 0, ${table("b", '"rows": 1, "r_loops": 0, "r_rows": null')}}}
      ]}}}`)
    assert.equal(
      outlineOf(root),
      "Union\n  Select #1\n    Table scan on a\n  Select #2\n    Table scan on b",
    )
    same([root.loops, root.inclusiveMs], [null, 1])
    const b = nodeOf(root, "Table scan on b")
    same([b.loops, b.actualRows, b.inclusiveMs, b.misestimate], [0, 0, 0, null])
  })

  test("does not say that the row read to plan never ran", () => {
    const { root } = read(
      `{"query_block": {"select_id": 1, "r_loops": 1, "r_total_time_ms": 0.01, "table": {"table_name": "a", "access_type": "const", "key": "PRIMARY", "r_loops": 0, "rows": 1, "r_rows": null}}}`,
    )
    const row = nodeOf(root, "Single row on a using PRIMARY")
    same([row.loops, row.actualRows, row.inclusiveMs, row.estimatedRows], [null, null, null, 1])
  })

  test("counts the reading of a table in the sort that does it", () => {
    const { root } = read(`{"query_block": {"select_id": 1, "r_loops": 1, "r_total_time_ms": 9,
      "nested_loop": [{"read_sorted_file": {"r_rows": 2, "filesort": {"sort_key": "a.b", "r_loops": 1,
        "r_total_time_ms": 6, "table": {"table_name": "a", "access_type": "ALL", "r_loops": 1,
          "rows": 3, "r_rows": 3, "r_table_time_ms": 1, "r_other_time_ms": 3}}}}]}}`)
    assert.equal(
      outlineOf(root),
      "Select #1\n  Read sorted file\n    Sort: a.b\n      Table scan on a",
    )
    const sort = nodeOf(root, "Sort")
    same([sort.inclusiveMs, sort.exclusiveMs], [6, 2])
  })

  test("names a write, and a step that it does not know", () => {
    const update = `{"query_block": {"select_id": 1, "table": {"update": 1, "table_name": "orders", "access_type": "range", "key": "PRIMARY", "rows": 2}}}`
    assert.equal(
      outlineOf(read(update, "update").root),
      "Update\n  Index range scan on orders using PRIMARY",
    )
    const all = `{"query_block": {"select_id": 1, "table": {"message": "Deleting all rows"}}}`
    assert.equal(outlineOf(read(all, "delete").root), "Delete\n  Deleting all rows")
    const insert = `{"query_block": {"select_id": 1, "table": {"table_name": "log"}}}`
    assert.equal(outlineOf(read(insert, "insert").root), "Insert\n  Table log")
    const later = `{"query_block": {"select_id": 1, "some-new_step": {"size": 3, "parts": [{${table("a", '"rows": 1')}}]}}}`
    assert.equal(outlineOf(read(later).root), "Select #1\n  Some new step\n    Table scan on a")
  })

  test("is refused when it is not one", () => {
    for (const text of ["", "[]", "{}", `{"query_block": 1}`, "-> Table scan on a"]) {
      assert.throws(() => read(text), PlanFormatError, text)
    }
  })
})

describe("an estimate that was wrong", () => {
  const scan = `{"query_block": {"select_id": 1, "r_loops": 1, "r_total_time_ms": 1, "nested_loop": [{${table("a", '"rows": 1000, "r_loops": 1, "r_rows": 4')}}]}}`
  const sort = `{"query_block": {"select_id": 1, "filesort": {"sort_key": "a", "temporary_table": {${table("a", '"rows": 1000, "r_loops": 1, "r_rows": 4')}}}}}`

  test("is told, unless a limit stopped the statement before", () => {
    const wrong = (text: string, limited: boolean) =>
      nodeOf(read(text, "select", limited).root, "Table scan on a").misestimate
    assert.equal(wrong(scan, false), "over")
    assert.equal(wrong(scan, true), null)
    // The sort needs every row, whatever the limit.
    assert.equal(wrong(sort, true), "over")
    assert.equal(wrong(scan.replace('"r_rows": 4', '"r_rows": 20000'), true), "under")
  })
})
