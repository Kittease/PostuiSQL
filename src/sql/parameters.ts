// Named parameters (`:name`) and the numbered ones (`$1`) that PostgreSQL understands.
import type { Dialect } from "../core/dialect.ts"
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

/** A token of the original statement, and what is sent in its place. */
interface Piece {
  original: string
  sent: string
}

/** A statement cut into pieces that follow each other, in the original as in what is sent. */
interface Binding {
  pieces: Piece[]
  names: string[]
  positional: number
}

function bind(sql: string, dialect: Dialect): Binding {
  const tokens = tokenize(sql, dialect)
  let positional = 0
  for (const token of tokens) {
    if (token.kind === "positional-parameter") {
      positional = Math.max(positional, Number(token.text.slice(1)))
    }
  }

  const names: string[] = []
  const pieces: Piece[] = []
  let last = ""
  for (const token of tokens) {
    let sent = token.text
    if (token.kind === "named-parameter") {
      const name = token.text.slice(1)
      if (!names.includes(name)) names.push(name)
      // `$` may be part of a word: `LIMIT:n` must not become `LIMIT$1`.
      const space = /[\w$\u0080-\uffff]/.test(last) ? " " : ""
      sent = `${space}$${positional + names.indexOf(name) + 1}`
    }
    pieces.push({ original: token.text, sent })
    last = sent.at(-1) ?? last
  }
  return { pieces, names, positional }
}

/**
 * Replaces each `:name` by a `$n`, the same one each time the name comes back. Names are case
 * sensitive, as in `psql`. Offsets after a replaced name differ from those of the original:
 * `positionBeforeBinding` gives those back.
 */
export function bindNamedParameters(sql: string, dialect: Dialect): BoundSql {
  const { pieces, names, positional } = bind(sql, dialect)
  return { sql: pieces.map((piece) => piece.sent).join(""), names, positional }
}

/**
 * Where in `sql` the server found an error, when it was sent as `bindNamedParameters` returns it.
 * Both positions are those of a `PgError`: in characters, counted from 1. Inside a `$n`, it is the
 * start of the name.
 */
export function positionBeforeBinding(sql: string, position: number, dialect: Dialect): number {
  let original = 1
  let sent = 1
  for (const piece of bind(sql, dialect).pieces) {
    const length = [...piece.sent].length
    if (position < sent + length) {
      return piece.sent === piece.original ? original + position - sent : original
    }
    original += [...piece.original].length
    sent += length
  }
  return original + position - sent
}

/**
 * Puts the names back in a message about `$1`, `$2`... of a statement that was sent as
 * `bindNamedParameters` returns it. A number that was typed stays, and so do the values that a
 * message quotes.
 */
export function messageBeforeBinding(
  message: string,
  { names, positional }: Pick<BoundSql, "names" | "positional">,
): string {
  return message.replace(
    /^\$(\d+)(?=: )|(\bparameter |\bat or near ")\$(\d+)\b/g,
    (found: string, first?: string, before?: string, second?: string) => {
      const name = names.at(Number(first ?? second) - positional - 1)
      const known = Number(first ?? second) > positional && name !== undefined
      return known ? `${before ?? ""}:${name}` : found
    },
  )
}

/** Lists the names of the parameters, each once, in order of appearance. */
export function namedParameters(sql: string, dialect: Dialect): string[] {
  return bindNamedParameters(sql, dialect).names
}
