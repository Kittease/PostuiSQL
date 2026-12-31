// Named parameters (`:name`), and those that a server takes, such as `$1` for PostgreSQL.
import type { Dialect } from "../core/dialect.ts"
import { tokenize } from "./tokenizer.ts"

/** A statement ready to be sent with bound values. */
export interface BoundSql {
  /** The statement with each `:name` replaced by a parameter of the server, such as `$1`. */
  sql: string
  /**
   * The names to bind, in the order of their values: `names[i]` is the parameter number
   * `positional + i + 1`. A name that is used twice is there twice when the dialect repeats its
   * parameters, as with `?`: `namedParameters` gives each once.
   */
  names: string[]
  /**
   * The highest number of the parameters that the statement already had, such as `$2`, and 0 when
   * there is none. Values for those come before the ones of `names`, so that a name never takes the
   * place of a number that was typed. A `?` has no number: each counts for one more. Beside a name,
   * its value could then not be told apart, so do not send a statement that has both.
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
      const number = /\d+$/.exec(token.text)?.[0]
      positional = number === undefined ? positional + 1 : Math.max(positional, Number(number))
    }
  }

  const names: string[] = []
  const pieces: Piece[] = []
  let last = ""
  for (const token of tokens) {
    let sent = token.text
    if (token.kind === "named-parameter") {
      const name = token.text.slice(1)
      const repeats = dialect.repeatsPlaceholders
      if (repeats || !names.includes(name)) names.push(name)
      const index = repeats ? names.length : names.indexOf(name) + 1
      // `$` may be part of a word: `LIMIT:n` must not become `LIMIT$1`.
      const space = /[\w$\u0080-\uffff]/.test(last) ? " " : ""
      sent = space + dialect.placeholder(positional + index)
    }
    pieces.push({ original: token.text, sent })
    last = sent.at(-1) ?? last
  }
  return { pieces, names, positional }
}

/**
 * Replaces each `:name` by a parameter of the server: the same `$n` each time the name comes back,
 * or one more `?`. Names are case sensitive, as in `psql`. Offsets after a replaced name differ from
 * those of the original: `positionBeforeBinding` gives those back.
 */
export function bindNamedParameters(sql: string, dialect: Dialect): BoundSql {
  const { pieces, names, positional } = bind(sql, dialect)
  return { sql: pieces.map((piece) => piece.sent).join(""), names, positional }
}

/**
 * Where in `sql` the server found an error, when it was sent as `bindNamedParameters` returns it.
 * Both positions are those of a `ServerError`: in characters, counted from 1. Inside what
 * replaces a name, it is the start of the name.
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
 * Puts the names back in a message about the parameters of a statement that was sent as
 * `bindNamedParameters` returns it. A number that was typed stays, and so do the values that a
 * message quotes.
 *
 * A client that refuses a value starts its message with `$1: `, `$2: `... in every dialect. What a
 * server says is only read when the dialect writes its parameters like that.
 */
export function messageBeforeBinding(
  message: string,
  { names, positional }: Pick<BoundSql, "names" | "positional">,
  dialect: Dialect,
): string {
  return message.replace(
    /^\$(\d+)(?=: )|(\bparameter |\bat or near ")\$(\d+)\b/g,
    (found: string, first?: string, before?: string, second?: string) => {
      const number = Number(first ?? second)
      const name = names.at(number - positional - 1)
      const isWritten = second === undefined || dialect.placeholder(number) === `$${second}`
      const known = isWritten && number > positional && name !== undefined
      return known ? `${before ?? ""}:${name}` : found
    },
  )
}

/** Lists the names of the parameters, each once, in order of appearance. */
export function namedParameters(sql: string, dialect: Dialect): string[] {
  return [...new Set(bind(sql, dialect).names)]
}
