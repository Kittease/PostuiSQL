// What an import has to know about a server of PostgreSQL, and how to read its errors.
import { type Column, PgError, type Relation, type ServerError } from "../../core/index.ts"
import type { ImportRules } from "../../db/import.ts"

/** The rules that `importRows` of `src/db` receives for PostgreSQL. `copy-import.ts` uses them too. */
export const importRules: ImportRules = {
  // The protocol counts them with 16 bits.
  maxParameters: 65_535,
  isAboutRows,
  parameterOf,
  columnsOf,
  sentenceOf,
}

/** By the class of the code: values, constraints, `WITH CHECK OPTION` and `RAISE`. */
function isAboutRows({ code }: ServerError): boolean {
  return ["22", "23", "44", "P0"].includes(code.slice(0, 2))
}

/**
 * Reads it in the context of the error, where it is whatever the language. After a quote, `$1`
 * belongs to the SQL of a trigger.
 */
function parameterOf({ where }: ServerError): number | null {
  const number = /^[^"$\n]*\$(\d+)/.exec(where ?? "")?.[1]
  return number === undefined ? null : Number(number)
}

function columnsOf(
  error: ServerError,
  relation: Relation,
  columns: readonly Column[],
): string | null {
  if (!(error instanceof PgError)) {
    return null
  }
  if (error.column !== null) {
    return error.column
  }
  const key = keyIn(error)
  if (key !== null) {
    const names = namesIn(key)
    const known = names.every((name) => relation.columns.some((column) => column.name === name))
    return known ? names.join(", ") : null
  }
  const type = error.dataType
  // The type is written with its schema when it is not in the search path.
  const typed = columns.filter(
    ({ typeName }) => type !== null && (typeName === type || typeName.endsWith(`.${type}`)),
  )
  return typed.length === 1 ? (typed.at(0)?.name ?? null) : null
}

/** The columns of `Key (a, b)=(1, 2) already exists`, in any language, or null. */
function keyIn({ code, detail }: ServerError): string | null {
  return code.startsWith("23") ? (/\(([^()]+)\)=\(/.exec(detail ?? "")?.[1] ?? null) : null
}

function namesIn(key: string): string[] {
  return key.split(", ").map((name) => name.replace(/^"(.*)"$/, "$1").replaceAll('""', '"'))
}

/** Where a COPY stopped. */
export interface CopyPlace {
  /** From 1, among the rows of this COPY. */
  readonly row: number
  /** The column whose text the server could not read, or null. */
  readonly column: string | null
}

/**
 * Reads the place in the context of an error, such as `COPY orders, line 7, column total: "x"`. Null
 * when it has none, as for what is checked once every row is there. The words are in the language of
 * the server: only the names and the number are looked at.
 *
 * @param columns the names of those that the COPY fills.
 * @param rows how many rows were sent, each on its line.
 */
export function copyPlaceOf(
  { where }: ServerError,
  table: string,
  columns: readonly string[],
  rows: number,
): CopyPlace | null {
  const start = `COPY ${table}, `
  // Those above it are the functions of a trigger, and those below belong to a value.
  const line = (where ?? "").split("\n").find((one) => one.startsWith(start))
  const found = /^\D*(\d+)(.*)$/.exec(line?.slice(start.length) ?? "")
  const row = Number(found?.[1] ?? 0)
  if (row < 1 || row > rows) {
    return null
  }
  const rest = found?.[2] ?? ""
  const named = columns.filter((name) => {
    const at = rest.indexOf(` ${name}`)
    // A word such as `column` comes before the name, and the value or a comment after it.
    return at > 0 && /^,\s*[^\s":]+$/.test(rest.slice(0, at)) && isEnd(rest.slice(at + 1), name)
  })
  // Of `size` and `size: new`, the longest one is the name.
  const longest = named.reduce((best, name) => (name.length > best.length ? name : best), "")
  return { row, column: longest === "" ? null : longest }
}

/** Whether a name is over where the text that starts with it goes on. */
function isEnd(text: string, name: string): boolean {
  return /^\s*[:,]/.test(text.slice(name.length))
}

/** A key that another table does not have. */
export interface MissingKey {
  readonly columns: readonly string[]
  /** Whether the values of a row, separated by a comma and a space, are those of the key. */
  readonly isOf: (values: string) => boolean
}

/**
 * The key in the detail of a foreign key violation, such as
 * `Key (a, b)=(1, 2) is not present in table "c"`, or null. The server leaves it out for a user who
 * cannot read the table.
 */
export function missingKeyOf(error: ServerError): MissingKey | null {
  const key = error.code === "23503" ? keyIn(error) : null
  const detail = error.detail ?? ""
  return key === null
    ? null
    : { columns: namesIn(key), isOf: (values) => detail.includes(`(${key})=(${values}) `) }
}

/** The message, with the values of the key when they are at fault. */
function sentenceOf(error: ServerError): string {
  const { message, detail, hint } = error
  const parts = [message, keyIn(error) === null ? null : detail, hint]
  return parts
    .filter((part): part is string => part !== null && part !== "")
    .map((part) => (/[.!?]$/.test(part) ? part : `${part}.`))
    .join(" ")
}
