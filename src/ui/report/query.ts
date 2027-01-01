// The query of a block: what is sent for it, and how its errors are told.
import {
  type Connection,
  type Dialect,
  type Field,
  isCancelled,
  RefusedError,
  type Row,
  ServerError,
} from "../../core/index.ts"
import { engineOf } from "../../engines/index.ts"
import { bindNamedParameters } from "../../sql/parameters.ts"
import { splitStatements } from "../../sql/statements.ts"
import { sentence } from "../session.ts"

/** The rows that are read of a result. A chart has no use for more. */
export const rowLimit = 10_000

/** What the query of a block gave. */
export interface BlockRows {
  readonly fields: readonly Field[]
  readonly rows: readonly Row[]
  /** Whether there were more rows than `rowLimit`. */
  readonly cut: boolean
}

/** What is wrong with the SQL of a block before it is sent, or null. */
export function problemOfSql(sql: string, dialect: Dialect): string | null {
  const { positional } = bindNamedParameters(sql, dialect)
  const { length } = splitStatements(sql, dialect)
  if (length === 0) {
    return "This block has no statement. Write one in its query."
  }
  if (length > 1) {
    return `This block has ${length} statements, and only one can run. Remove the others.`
  }
  return positional > 0
    ? `The parameter ${dialect.placeholder(positional)} cannot be given a value. Write it as :name.`
    : null
}

/**
 * Runs the query of a block in a read-only transaction of its own: a report runs as soon as it is
 * opened, so it must never write. Rejects with an error whose message is for the user, or as
 * cancelled when the signal is aborted.
 */
export async function readBlock(
  connection: Connection,
  sql: string,
  values: ReadonlyMap<string, string>,
  signal: AbortSignal,
): Promise<BlockRows> {
  const { dialect } = engineOf(connection.target)
  const problem = problemOfSql(sql, dialect)
  if (problem !== null) {
    throw new Error(problem)
  }
  const bound = bindNamedParameters(sql, dialect)
  const params = bound.names.map((name) => values.get(name) ?? "")
  try {
    return await connection.transaction(
      async (transaction) => {
        // One more, to know whether there are others.
        const maxRows = rowLimit + 1
        const portal = await transaction.openPortal(bound.sql, params, { signal, maxRows })
        const { rows } = await portal.fetch(maxRows, { signal })
        await portal.close()
        return { fields: portal.fields, rows: rows.slice(0, rowLimit), cut: rows.length > rowLimit }
      },
      { readOnly: true, signal },
    )
  } catch (error) {
    if (signal.aborted && isCancelled(error)) {
      throw error
    }
    throw new Error(explain(error, bound.names))
  }
}

/** Says an error in the terms of the report: the names of its parameters, and that it only reads. */
function explain(error: unknown, names: readonly string[]): string {
  if (error instanceof ServerError) {
    const hint = error.hint === null ? "" : ` Hint: ${sentence(error.hint)}`
    return error.problem === "read-only"
      ? `A report can only read: ${sentence(error)}`
      : `${sentence(error)}${hint}`
  }
  if (error instanceof RefusedError) {
    const [, number = "", reason = ""] = /^\$(\d+): (.*)$/s.exec(error.message) ?? []
    const name = number === "" ? undefined : names.at(Number(number) - 1)
    return name === undefined ? sentence(error) : `The parameter :${name}: ${sentence(reason)}`
  }
  return sentence(error)
}
