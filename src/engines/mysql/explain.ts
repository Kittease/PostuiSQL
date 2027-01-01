// Asks MySQL how it runs a statement, for an engine whose `explain` is `measure-reads`.
import type { Connection, Transaction } from "../../core/connection.ts"
import { RefusedError } from "../../core/errors.ts"
import type { ReadPlan, ReadPlanOptions } from "../../core/plan.ts"
import type { ResultSet, Value } from "../../core/result.ts"
import { mysqlDialect } from "./dialect.ts"
import { MysqlError } from "./errors.ts"
import { type Explained, explainWith } from "./explain-run.ts"
import { hasNoTree, readTable, readTree } from "./explain-tree.ts"
import { PlanFormatError, planOf, type Step } from "./plan-steps.ts"

/** The first version that measures a statement and names the format of its plan: 8.0.21. */
const firstVersion = 80_021

/** The server stopped the statement. It is a warning of a plan, which then tells a part only. */
const interrupted = 1317

/**
 * Reads the plan of one statement: its tree, or its table for the `UPDATE` or the `DELETE` of a single
 * table, which has no tree and no cost.
 *
 * With `analyze` the statement runs, and only when it reads. See `explainWith` for what is undone and
 * refused. Rejects with a `PlanFormatError` when the answer cannot be read.
 */
export async function readPlan(
  connection: Connection,
  sql: string,
  options: ReadPlanOptions,
): Promise<ReadPlan> {
  const { version, versionNumber } = connection.server
  if (versionNumber < firstVersion) {
    throw new RefusedError(
      `This server is MySQL ${version}, and PostuiSQL reads the plans of MySQL 8.0.21 or later. Run the statement with EXPLAIN in front of it.`,
    )
  }
  const { analyze, params = [], signal } = options
  return explainWith(connection, sql, options, mysqlDialect, async (session, explained) => {
    const command = analyze ? "EXPLAIN ANALYZE FORMAT=TREE" : "EXPLAIN FORMAT=TREE"
    const answer = await session.execute(`${command} ${explained.text}`, params, { signal })
    checkWhole(answer)
    const tree = answer.rows.at(0)?.at(0) ?? null
    if (tree === null) {
      throw new PlanFormatError("it is empty")
    }
    return hasNoTree(tree)
      ? planTable(session, explained, params, signal)
      : readOf(readTree(tree), JSON.stringify({ EXPLAIN: tree.trimEnd().split("\n") }, null, 2))
  })
}

/** When the limit of time of the session stops a statement, MySQL gives the plan of what was done. */
function checkWhole({ notices }: ResultSet): void {
  const stopped = notices.find(({ code }) => code === String(interrupted))
  if (stopped !== undefined) {
    throw new MysqlError(interrupted, "70100", stopped.message)
  }
}

async function planTable(
  session: Pick<Transaction, "execute">,
  { kind, text }: Explained,
  params: readonly Value[],
  signal: AbortSignal | undefined,
): Promise<ReadPlan> {
  const answer = await session.execute(`EXPLAIN FORMAT=TRADITIONAL ${text}`, params, { signal })
  // As the trees of MySQL start for a write to several tables.
  return readOf(readTable(answer, kind === "delete" ? "Delete from" : "Update"), tableText(answer))
}

/** A plan as every engine gives it. MySQL does not tell the time of planning. */
function readOf(root: Step, text: string): ReadPlan {
  return {
    text,
    plans: [{ root: planOf(root), planningMs: null, executionMs: null, details: [] }],
  }
}

/** The table as JSON, a row on each line: a plan is copied as JSON. */
function tableText({ fields, rows }: ResultSet): string {
  const lines = rows.map((row) => {
    const values = fields.map(
      ({ name }, at) => `${JSON.stringify(name)}: ${JSON.stringify(row.at(at) ?? null)}`,
    )
    return `  {${values.join(", ")}}`
  })
  return `[\n${lines.join(",\n")}\n]`
}
