import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createTestDatabase } from "../../test/helpers/db.ts"
import { explainCommands } from "../engines/postgresql/explain.ts"
import { type ExplainOptions, parseExplain } from "./explain.ts"

const db = createTestDatabase()

/** Sends the commands in one session, between `first` and `last`, and returns what it printed. */
function explain(
  sql: string,
  transactionState: ExplainOptions["transactionState"],
  first = "",
  last = "",
): string {
  const { before, explain, after } = explainCommands(sql, { analyze: true, transactionState })
  return db.psql(`${first}\n${before};\n${explain};\n${after};\n${last}`)
}

const count = "SELECT count(*) FROM public.order_line_returns"

describe("ANALYZE of a statement that writes", () => {
  const statements: [sql: string, type: string][] = [
    ["DELETE FROM public.order_line_returns", "ModifyTable"],
    [
      "WITH gone AS (DELETE FROM public.order_line_returns RETURNING *) SELECT count(*) FROM gone",
      "Aggregate",
    ],
    ["CREATE TABLE public.copied AS SELECT * FROM public.products", "Seq Scan"],
  ]
  for (const [sql, type] of statements) {
    test(`measures and undoes: ${sql}`, () => {
      const [plan] = parseExplain(explain(sql, "idle"))
      assert.equal(plan?.root.type, type)
      assert.ok((plan?.root.inclusiveMs ?? 0) > 0)
      assert.equal(db.psql(count), "200")
      assert.equal(db.psql("SELECT to_regclass('public.copied') IS NULL"), "t")
    })
  }

  test("undoes the writes of a function called by a SELECT", () => {
    db.psql(`CREATE FUNCTION public.forget() RETURNS void LANGUAGE sql
      AS 'DELETE FROM public.order_line_returns'`)
    explain("SELECT public.forget()", "idle")
    assert.equal(db.psql(count), "200")
  })

  test("keeps what the user did before in the same transaction", () => {
    const output = explain(
      "DELETE FROM public.order_line_returns",
      "in-transaction",
      "BEGIN; DELETE FROM public.order_line_returns WHERE id <= 50;",
      `${count}; ROLLBACK;`,
    )
    const end = output.lastIndexOf("\n")
    assert.equal(parseExplain(output.slice(0, end))[0]?.root.type, "ModifyTable")
    assert.equal(output.slice(end + 1), "150")
  })
})

test("a plain EXPLAIN is read too", () => {
  const { explain } = explainCommands("SELECT * FROM public.orders ORDER BY total;", {
    analyze: false,
    transactionState: "idle",
  })
  const [plan] = parseExplain(db.psql(explain))
  assert.equal(plan?.root.type, "Sort")
  assert.equal(plan?.root.children[0]?.relation, "orders")
  assert.equal(plan?.root.loops, null)
})
