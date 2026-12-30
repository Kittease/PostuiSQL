// Named parameters (`:name`) and the numbered ones (`$1`) that PostgreSQL understands.
import { tokenize } from "./tokenizer.ts"

/** A statement ready to be sent with bound values. */
export interface BoundSql {
  /** The statement with each `:name` replaced by a `$n`. */
  sql: string
  /** The names to bind, in order. The value of `names[i]` is that of `$(positional + i + 1)`. */
  names: string[]
  /**
   * The highest `$n` that the statement already had, 0 when there is none. Values for those come
   * before the ones of `names`, so that a name never takes the place of a number that was typed.
   */
  positional: number
}

/**
 * Replaces each `:name` by a `$n`, the same one each time the name comes back. Names are case
 * sensitive, as in `psql`. Offsets after a replaced name differ from those of the original.
 */
export function bindNamedParameters(sql: string): BoundSql {
  const tokens = tokenize(sql)
  let positional = 0
  for (const token of tokens) {
    if (token.kind === "positional-parameter") {
      positional = Math.max(positional, Number(token.text.slice(1)))
    }
  }

  const names: string[] = []
  let bound = ""
  for (const token of tokens) {
    if (token.kind !== "named-parameter") {
      bound += token.text
      continue
    }
    const name = token.text.slice(1)
    if (!names.includes(name)) names.push(name)
    // `$` may be part of a word: `LIMIT:n` must not become `LIMIT$1`.
    if (/[\w$\u0080-\uffff]/.test(bound.at(-1) ?? "")) bound += " "
    bound += `$${positional + names.indexOf(name) + 1}`
  }
  return { sql: bound, names, positional }
}

/** Lists the names of the parameters, each once, in order of appearance. */
export function namedParameters(sql: string): string[] {
  return bindNamedParameters(sql).names
}
