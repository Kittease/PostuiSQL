// What an import has to know about a server of PostgreSQL, and how to read its errors.
import { type Column, PgError, type Relation, type ServerError } from "../../core/index.ts"
import type { ImportRules } from "../../db/import.ts"

/** The rules that `importRows` of `src/db` receives for PostgreSQL. */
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
    const names = key
      .split(", ")
      .map((name) => name.replace(/^"(.*)"$/, "$1").replaceAll('""', '"'))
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

/** The message, with the values of the key when they are at fault. */
function sentenceOf(error: ServerError): string {
  const { message, detail, hint } = error
  const parts = [message, keyIn(error) === null ? null : detail, hint]
  return parts
    .filter((part): part is string => part !== null && part !== "")
    .map((part) => (/[.!?]$/.test(part) ? part : `${part}.`))
    .join(" ")
}
