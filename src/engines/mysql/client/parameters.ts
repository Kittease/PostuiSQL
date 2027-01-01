// Checks the values of a statement before it runs, with what the server knows of its parameters. MySQL
// 8 tells their types. MariaDB and older versions do not: see `compared-columns.ts`.
import { type Dialect, RefusedError, type Value } from "../../../core/index.ts"
import { describeParameters } from "./compared-columns.ts"
import type { PreparedStatement, Session } from "./session.ts"

/** What the text of a value looks like, and what to say of another one. */
interface Form {
  readonly pattern: RegExp
  readonly advice: string
}

const wholeNumber: Form = {
  pattern: /^\s*[+-]?\d+\s*$/,
  advice: "is not a valid integer. Write a whole number, such as 42.",
}
const number: Form = {
  pattern: /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?\s*$/i,
  advice: "is not a valid number. Write digits, such as 3.14.",
}
const date: Form = {
  pattern: /^\s*\d{4}-\d{1,2}-\d{1,2}(?:[ T].*)?$/,
  advice: "is not a valid date. Write the year first, such as 2026-12-31.",
}

/** The forms of the types of the protocol. Any other text is left to the server. */
const forms: ReadonlyMap<number, Form> = new Map<number, Form>([
  [1, wholeNumber],
  [2, wholeNumber],
  [3, wholeNumber],
  [8, wholeNumber],
  [9, wholeNumber],
  [13, wholeNumber],
  [4, number],
  [5, number],
  [246, number],
  [7, date],
  [10, date],
  [12, date],
])

/** The first version of MySQL that gives a type to its parameters, 8.0.22. */
const firstWithTypes = 80_022

/**
 * The values to send for a statement that was prepared, once they are checked as `checkedValues` does.
 *
 * @param sql the text of the statement.
 */
export async function valuesFor(
  session: Session,
  { parameters }: PreparedStatement,
  sql: string,
  dialect: Dialect,
  values: readonly Value[],
): Promise<readonly Value[]> {
  const tellsTypes = !session.isMariaDb && session.server.versionNumber >= firstWithTypes
  if (tellsTypes || values.length !== parameters.length) {
    return checkedValues(
      values,
      parameters.map(({ type }): number | null => type),
    )
  }
  // A number means the same beside a column of any type.
  const isNeeded = values.map((value) => value !== null && !number.pattern.test(value))
  return checkedValues(values, await describeParameters(session, sql, dialect, isNeeded))
}

/**
 * Checks that there is one value for each parameter, and that each can be of its type. Otherwise the
 * server would read `abc` as 0, and find the rows that have it. Throws a `RefusedError`.
 *
 * Returns the values to send: `true` and `false` are 1 and 0 beside a number, as they are in SQL.
 *
 * @param types those of the parameters, as the protocol numbers them, or null when it is not known.
 */
export function checkedValues(
  values: readonly Value[],
  types: readonly (number | null)[],
): readonly Value[] {
  if (values.length !== types.length) {
    const needed = types.length === 1 ? "1 value" : `${types.length} values`
    throw new RefusedError(
      `The statement needs ${needed}, not ${values.length}. Give one value for each ? of the statement.`,
    )
  }
  return values.map((value, index): Value => {
    const type = types[index] ?? null
    const form = type === null ? undefined : forms.get(type)
    if (value === null || form === undefined || form.pattern.test(value)) {
      return value
    }
    if (form === wholeNumber && /^(?:true|false)$/i.test(value)) {
      return value.toLowerCase() === "true" ? "1" : "0"
    }
    throw new RefusedError(`$${index + 1}: "${value}" ${form.advice}`)
  })
}
