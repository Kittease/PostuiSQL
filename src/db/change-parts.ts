// Writes a statement in two forms at once: what is sent, and what the user reviews.
import type { Dialect } from "../core/dialect.ts"
import type { Value } from "../core/result.ts"

/** A value inside a statement: a parameter in what is sent, a literal in what is shown. */
export interface BoundValue {
  readonly column: string
  readonly value: Value
  readonly typeOid: number
}

/** A piece of a statement: SQL, or a value. */
export type Part = string | BoundValue

/** A statement in its two forms. The fields are those of `ChangeStatement`. */
export interface RenderedSql {
  readonly sql: string
  readonly params: readonly Value[]
  readonly paramColumns: readonly string[]
  readonly display: string
}

/** Puts a separator between lists of parts. */
export function separate(items: readonly Part[][], separator: string): Part[] {
  return items.flatMap((item, index) => (index === 0 ? item : [separator, ...item]))
}

/** Writes both forms from the same parts, so that what is shown is what runs. */
export function render(parts: readonly Part[], dialect: Dialect): RenderedSql {
  const params: Value[] = []
  const paramColumns: string[] = []
  let sql = ""
  let display = ""
  for (const part of parts) {
    if (typeof part === "string") {
      sql += part
      display += part
    } else {
      params.push(part.value)
      paramColumns.push(part.column)
      sql += dialect.placeholder(params.length)
      display += dialect.literal(part.value, part.typeOid, "change")
    }
  }
  return { sql, params, paramColumns, display }
}
