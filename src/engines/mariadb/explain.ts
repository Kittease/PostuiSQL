// Asks MariaDB how it runs a statement, for an engine whose `explain` is `measure-reads`.
import type { Connection } from "../../core/connection.ts"
import type { ReadPlan, ReadPlanOptions } from "../../core/plan.ts"
import { tokenize } from "../../sql/tokenizer.ts"
import { explainWith } from "../mysql/explain-run.ts"
import { PlanFormatError } from "../mysql/plan-steps.ts"
import { mariadbDialect } from "./dialect.ts"
import { readJson } from "./explain-json.ts"

/**
 * Reads the plan of one statement. It has a cost from MariaDB 11 on.
 *
 * With `analyze` the statement runs, and only when it reads. See `explainWith` for what is undone and
 * refused. Rejects with a `PlanFormatError` when the answer cannot be read.
 */
export async function readPlan(
  connection: Connection,
  sql: string,
  options: ReadPlanOptions,
): Promise<ReadPlan> {
  const { analyze, params = [], signal } = options
  return explainWith(connection, sql, options, mariadbDialect, async (session, explained) => {
    const { kind, text } = explained
    const command = analyze ? "ANALYZE FORMAT=JSON" : "EXPLAIN FORMAT=JSON"
    const { rows } = await session.execute(`${command} ${text}`, params, { signal })
    const plan = rows.at(0)?.at(0) ?? null
    if (plan === null) {
      throw new PlanFormatError("it is empty")
    }
    return { text: plan, plans: [readJson(plan, { kind, limited: hasLimit(text) })] }
  })
}

/** Whether a statement can stop before its last row. */
function hasLimit(sql: string): boolean {
  return [...tokenize(sql, mariadbDialect)].some(
    ({ kind, text }) => kind === "keyword" && /^(?:limit|fetch)$/i.test(text),
  )
}
