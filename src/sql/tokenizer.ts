// A lossless SQL lexer that follows the rules of PostgreSQL's own (src/backend/parser/scan.l),
// with standard_conforming_strings on. It never fails: what cannot be read is still a token.
import { isKeyword } from "./keywords.ts"

/**
 * What a token is.
 *
 * - `keyword`: a word that is syntax. Built-in types and functions are identifiers.
 * - `identifier`, `quoted-identifier`: `orders`, `"Order"`, `U&"d\0061t"`.
 * - `string`: any form of literal, prefix and quotes included: `'a'`, `E'\n'`, `B'1'`, `X'f'`,
 *   `N'a'`, `U&'\0061'`, `$tag$a$tag$`.
 * - `operator`: includes `*`, `::` and `:=`.
 * - `punctuation`: `( ) [ ] , ; .`, `..`, and a `:` that starts nothing else.
 * - `positional-parameter`: `$1`.
 * - `named-parameter`: `:name`.
 * - `line-comment`: does not include the line break that ends it.
 * - `unknown`: one character that means nothing in SQL, such as `{` or a lone `$`.
 */
export type TokenKind =
  | "whitespace"
  | "line-comment"
  | "block-comment"
  | "keyword"
  | "identifier"
  | "quoted-identifier"
  | "string"
  | "number"
  | "operator"
  | "punctuation"
  | "positional-parameter"
  | "named-parameter"
  | "unknown"

/** A piece of SQL text. */
export interface Token {
  kind: TokenKind
  /** The exact source text: `sql.slice(start, end)`. */
  text: string
  /** Offset of the first character, in UTF-16 code units like every string index. */
  start: number
  /** Offset just after the last character. */
  end: number
  /** False for a string, quoted identifier or block comment that the text ends inside of. */
  closed: boolean
}

// Like PostgreSQL, every character outside ASCII may be part of a name.
const whitespace = /[ \t\n\r\f\v]+/y
const lineComment = /--[^\n\r]*/y
const word = /[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*/y
const namedParameter = /:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*/y
const positionalParameter = /\$\d+/y
const dollarQuote = /\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/y
const stringPrefix = /(?:[EeBbXxNn]|[Uu]&)?'/y
const quotedIdentifierPrefix = /(?:[Uu]&)?"/y
const punctuation = /\.\.|[()[\],;.:]/y
// The dot of `1..10` belongs to the range, not to the number.
const number =
  /0[xX](?:_?[\da-fA-F])+|0[oO](?:_?[0-7])+|0[bB](?:_?[01])+|(?:\d(?:_?\d)*(?:\.(?!\.)(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?/y

const operatorCharacters = "~!@#^&|`?+-*/%<>="

/** Returns the end of the match of a sticky pattern at `start`, or -1. */
function match(pattern: RegExp, sql: string, start: number): number {
  pattern.lastIndex = start
  return pattern.test(sql) ? pattern.lastIndex : -1
}

/** Returns the offset after the closing quote, or -1. A doubled quote does not close. */
function endOfQuoted(sql: string, from: number, quote: string): number {
  let at = sql.indexOf(quote, from)
  while (at !== -1 && sql[at + 1] === quote) at = sql.indexOf(quote, at + 2)
  return at === -1 ? -1 : at + 1
}

/** Like `endOfQuoted` for `E'...'`, where a backslash also escapes the next character. */
function endOfEscapeString(sql: string, from: number): number {
  let at = from
  while (at < sql.length) {
    const character = sql[at]
    if (character === "\\") at += 2
    else if (character !== "'") at += 1
    else if (sql[at + 1] === "'") at += 2
    else return at + 1
  }
  return -1
}

/** Returns the offset after the end of a block comment, or -1. Block comments nest. */
function endOfBlockComment(sql: string, start: number): number {
  let depth = 1
  let at = start + 2
  while (at < sql.length) {
    if (sql.startsWith("*/", at)) {
      at += 2
      depth -= 1
      if (depth === 0) return at
    } else if (sql.startsWith("/*", at)) {
      at += 2
      depth += 1
    } else {
      at += 1
    }
  }
  return -1
}

/** Returns the end of the operator at `start`, or `start` when there is none. */
function endOfOperator(sql: string, start: number): number {
  let end = start
  let mayEndWithSign = false
  while (end < sql.length) {
    const character = sql.charAt(end)
    if (!operatorCharacters.includes(character)) break
    if (sql.startsWith("--", end) || sql.startsWith("/*", end)) break
    if ("~!@#^&|`?%".includes(character)) mayEndWithSign = true
    end += 1
  }
  // PostgreSQL reads `a=-1` as `a = -1`, but `@-` is one operator.
  if (!mayEndWithSign) {
    while (end > start + 1 && "+-".includes(sql.charAt(end - 1))) end -= 1
  }
  return end
}

/**
 * Splits SQL into tokens. Joining their texts gives the input back, whatever the input is.
 *
 * A `:name` is a parameter wherever `psql` would see one, so an array slice between names needs a
 * space: `a[1: n]`.
 */
export function tokenize(sql: string): Token[] {
  return readTokens(sql, 0, "", () => false)
}

/**
 * Reads the tokens from the offset `from` on, where a token starts. `before` is what `wordBefore`
 * gives there. It stops at the end of the text, or before a token for which `isKnown` is true: it
 * receives the offset of that token, and what `wordBefore` gives there.
 */
export function readTokens(
  sql: string,
  from: number,
  before: string,
  isKnown: (start: number, before: string) => boolean,
): Token[] {
  const tokens: Token[] = []
  let start = from
  // The last token that is neither space nor comment, in lower case when it is a word.
  let previous = before
  // 'a' 'b' on two lines is one string to PostgreSQL: after E'a', 'b' has backslash escapes too.
  let afterEscapeString = false
  let lineBreakSince = false

  /** Adds the token that ends at `end`; -1 means that it is not closed and takes all the rest. */
  function add(kind: TokenKind, end: number): void {
    const closed = end !== -1
    const stop = closed ? end : sql.length
    const text = sql.slice(start, stop)
    tokens.push({ kind, text, start, end: stop, closed })
    start = stop
    if (kind === "whitespace") {
      if (afterEscapeString && /[\n\r]/.test(text)) lineBreakSince = true
    } else if (kind !== "line-comment") {
      afterEscapeString = false
      lineBreakSince = false
      if (kind !== "block-comment") previous = text
    }
  }

  while (start < sql.length && (afterEscapeString || !isKnown(start, previous))) {
    let end = match(whitespace, sql, start)
    if (end !== -1) {
      add("whitespace", end)
      continue
    }

    end = match(lineComment, sql, start)
    if (end !== -1) {
      add("line-comment", end)
      continue
    }

    if (sql.startsWith("/*", start)) {
      add("block-comment", endOfBlockComment(sql, start))
      continue
    }

    end = match(stringPrefix, sql, start)
    if (end !== -1) {
      const first = sql[start]
      const escapes: boolean =
        first === "E" || first === "e" || (first === "'" && afterEscapeString && lineBreakSince)
      add("string", escapes ? endOfEscapeString(sql, end) : endOfQuoted(sql, end, "'"))
      afterEscapeString = escapes
      continue
    }

    end = match(quotedIdentifierPrefix, sql, start)
    if (end !== -1) {
      add("quoted-identifier", endOfQuoted(sql, end, '"'))
      continue
    }

    end = match(word, sql, start)
    if (end !== -1) {
      const lower = sql.slice(start, end).toLowerCase()
      add(isKeyword(lower, previous) ? "keyword" : "identifier", end)
      previous = lower
      continue
    }

    end = match(number, sql, start)
    if (end !== -1) {
      add("number", end)
      continue
    }

    end = match(positionalParameter, sql, start)
    if (end !== -1) {
      add("positional-parameter", end)
      continue
    }

    end = match(dollarQuote, sql, start)
    if (end !== -1) {
      const delimiter = sql.slice(start, end)
      const closing = sql.indexOf(delimiter, end)
      add("string", closing === -1 ? -1 : closing + delimiter.length)
      continue
    }

    if (sql.startsWith("::", start) || sql.startsWith(":=", start)) {
      add("operator", start + 2)
      continue
    }

    end = match(namedParameter, sql, start)
    if (end !== -1) {
      add("named-parameter", end)
      continue
    }

    end = match(punctuation, sql, start)
    if (end !== -1) {
      add("punctuation", end)
      continue
    }

    end = endOfOperator(sql, start)
    if (end > start) add("operator", end)
    else add("unknown", start + 1)
  }

  return tokens
}

/**
 * The word or symbol before the token at `index`, which is all that its reading depends on besides
 * the text that follows: words are in lower case, and there is none at the start. Null after a
 * string, which depends on more.
 */
export function wordBefore(tokens: readonly Token[], index: number): string | null {
  for (let at = index - 1; at >= 0; at--) {
    const token = tokens[at]
    if (token === undefined) return ""
    switch (token.kind) {
      case "whitespace":
      case "line-comment":
      case "block-comment":
        break
      case "string":
        return null
      case "keyword":
      case "identifier":
        return token.text.toLowerCase()
      default:
        return token.text
    }
  }
  return ""
}

/** The index of the first token that ends after `offset`, or how many there are. */
export function tokenAfter(tokens: readonly Token[], offset: number): number {
  let low = 0
  let high = tokens.length
  while (low < high) {
    const middle = (low + high) >> 1
    if ((tokens[middle]?.end ?? 0) > offset) {
      high = middle
    } else {
      low = middle + 1
    }
  }
  return low
}

/**
 * The index of the last space before `offset`, from `first` on, that what is after it cannot
 * change: the tokens before it stay the same whatever is written from `offset` on. -1 without one.
 */
export function lastSpaceBefore(tokens: readonly Token[], offset: number, first = 0): number {
  for (let index = tokenAfter(tokens, offset - 1); index >= first; index--) {
    const token = tokens[index]
    const isSpace = token?.kind === "whitespace" && token.start < offset
    if (isSpace && wordBefore(tokens, index) !== null) return index
  }
  return -1
}
