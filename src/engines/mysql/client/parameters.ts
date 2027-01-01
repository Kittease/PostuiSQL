// Checks the values of a statement before it runs, with what the server knows of its parameters. MySQL
// 8 tells their types. MariaDB and older versions do not, and judge the values when the statement runs.
import { RefusedError, type Value } from "../../../core/index.ts"
import type { ColumnPacket } from "./packets.ts"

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
  [4, number],
  [5, number],
  [246, number],
  [7, date],
  [10, date],
  [12, date],
])

/**
 * Checks that there is one value for each parameter, and that each can be of its type. Otherwise the
 * server would read `abc` as 0, and find the rows that have it. Throws a `RefusedError`.
 */
export function checkValues(values: readonly Value[], parameters: readonly ColumnPacket[]): void {
  if (values.length !== parameters.length) {
    const needed = parameters.length === 1 ? "1 value" : `${parameters.length} values`
    throw new RefusedError(
      `The statement needs ${needed}, not ${values.length}. Give one value for each ? of the statement.`,
    )
  }
  for (const [index, { type }] of parameters.entries()) {
    const value = values[index] ?? null
    const form = forms.get(type)
    if (value !== null && form !== undefined && !form.pattern.test(value)) {
      throw new RefusedError(`$${index + 1}: "${value}" ${form.advice}`)
    }
  }
}
