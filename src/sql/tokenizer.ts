// A lossless SQL lexer that follows the rules of a dialect. It never fails: what cannot be read is
// still a token.
import type { Dialect } from "../core/dialect.ts"

/**
 * What a token is.
 *
 * - `keyword`: a word that is syntax. Built-in types and functions are identifiers.
 * - `identifier`, `quoted-identifier`: `orders`, `"Order"`, `U&"d\0061t"`.
 * - `string`: any form of literal, prefix and quotes included, such as `'a'`, `E'\n'` or
 *   `$tag$a$tag$` for PostgreSQL.
 * - `operator`: includes `*`, `::` and `:=`.
 * - `punctuation`: `( ) [ ] , ; .`, `..`, a `:` that starts nothing else, and what opens and closes
 *   a comment that the server runs.
 * - `delimiter`: what ends a statement, in a dialect with a command that changes it. A `;` that no
 *   longer ends one is `punctuation`.
 * - `variable`: `@a`, `@@global.a`, or the host of an account.
 * - `positional-parameter`: `$1`.
 * - `named-parameter`: `:name`, and `@name` or `$name` for some engines.
 * - `line-comment`: does not include the line break that ends it. Also a command of a client, such as
 *   `DELIMITER $$`, which the server must not receive.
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
  | "delimiter"
  | "variable"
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

// Every character outside ASCII may be part of a name.
const whitespace = /[ \t\n\r\f\v]+/y
const word = /[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*/y
const dollarQuote = /\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/y
const punctuation = /\.\.|[()[\],;.:]/y
// The dot of `1..10` belongs to the range, not to the number.
const number =
  /0[xX](?:_?[\da-fA-F])+|0[oO](?:_?[0-7])+|0[bB](?:_?[01])+|(?:\d(?:_?\d)*(?:\.(?!\.)(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?/y

/** Returns the end of the match of a sticky pattern at `start`, or -1. */
function match(pattern: RegExp, sql: string, start: number): number {
  pattern.lastIndex = start
  return pattern.test(sql) ? pattern.lastIndex : -1
}

/** The quote that closes a name opened by this one. */
export function closingQuote(quote: string): string {
  return quote === "[" ? "]" : quote
}

/** Returns the offset after the closing quote, or -1. A doubled quote does not close. */
function endOfQuoted(sql: string, from: number, quote: string): number {
  // A bracket cannot be in the name that it closes: two of them are not one.
  if (quote === "[") return sql.indexOf("]", from) + 1 || -1
  let at = sql.indexOf(quote, from)
  while (at !== -1 && sql[at + 1] === quote) at = sql.indexOf(quote, at + 2)
  return at === -1 ? -1 : at + 1
}

/** Like `endOfQuoted` where a backslash also escapes the next character, as in `E'...'`. */
function endOfEscaped(sql: string, from: number, quote: string): number {
  let at = from
  while (at < sql.length) {
    const character = sql[at]
    if (character === "\\") at += 2
    else if (character !== quote) at += 1
    else if (sql[at + 1] === quote) at += 2
    else return at + 1
  }
  return -1
}

/**
 * Returns the offset after the end of the block comment at `start`, or -1.
 *
 * @param nested whether it can hold others.
 */
export function endOfBlockComment(sql: string, start: number, nested: boolean): number {
  let depth = 1
  let at = start + 2
  while (at < sql.length) {
    if (sql.startsWith("*/", at)) {
      at += 2
      depth -= 1
      if (depth === 0) return at
    } else if (nested && sql.startsWith("/*", at)) {
      at += 2
      depth += 1
    } else {
      at += 1
    }
  }
  return -1
}

/** Returns the end of the operator at `start`, or `start` when there is none. */
function endOfOperator(
  sql: string,
  start: number,
  characters: string,
  lineComment: RegExp,
): number {
  let end = start
  let mayEndWithSign = false
  while (end < sql.length) {
    const character = sql.charAt(end)
    if (!characters.includes(character)) break
    // No comment starts at `start`: it would have been read as one. Most operators end there.
    if (end > start && (sql.startsWith("/*", end) || match(lineComment, sql, end) !== -1)) break
    if ("~!@#^&|`?%".includes(character)) mayEndWithSign = true
    end += 1
  }
  // `a=-1` is `a = -1`, but `@-` is one operator.
  if (!mayEndWithSign) {
    while (end > start + 1 && "+-".includes(sql.charAt(end - 1))) end -= 1
  }
  return end
}

/** Whether there are only blanks between the start of a line and an offset. */
function startsLine(sql: string, offset: number): boolean {
  let at = offset - 1
  while (at >= 0 && (sql[at] === " " || sql[at] === "\t")) at -= 1
  return at < 0 || sql[at] === "\n"
}

/**
 * Whether what was chosen to end the statements is at `start`. A word, such as `go`, does not end
 * them when it is the start of a longer one.
 */
function isDelimiterAt(sql: string, start: number, delimiter: string): boolean {
  if (!sql.startsWith(delimiter, start)) return false
  return !/\w$/.test(delimiter) || !/^\w/.test(sql.charAt(start + delimiter.length))
}

/** Where a word ends: before the delimiter in `END$$`, although `$` can be part of a word. */
function endBeforeDelimiter(
  sql: string,
  start: number,
  end: number,
  delimiter: string | null,
): number {
  if (delimiter === null || /^\w/.test(delimiter)) return end
  const at = sql.slice(start, end).indexOf(delimiter)
  return at > 0 ? start + at : end
}

/**
 * Whether a text has something that changes how all that follows is read, however far it is: a
 * comment that the server runs, or a command that changes what ends a statement. The tokens after it
 * then depend on more than `wordBefore` tells, and the text has to be read from its start.
 */
export function hasLastingEffects(sql: string, { lexical }: Dialect): boolean {
  const { executedComment, delimiterCommand } = lexical
  if (executedComment !== null) {
    for (let at = sql.indexOf("/*"); at !== -1; at = sql.indexOf("/*", at + 1)) {
      if (match(executedComment, sql, at) !== -1) return true
    }
  }
  if (delimiterCommand !== null) {
    let at = 0
    do {
      while (sql[at] === " " || sql[at] === "\t") at += 1
      if (match(delimiterCommand, sql, at) !== -1) return true
      at = sql.indexOf("\n", at) + 1
    } while (at > 0)
  }
  return false
}

/**
 * Splits SQL into tokens. Joining their texts gives the input back, whatever the input is.
 *
 * A `:name` is a parameter wherever `psql` would see one, so an array slice between names needs a
 * space: `a[1: n]`.
 */
export function tokenize(sql: string, dialect: Dialect): Token[] {
  return readTokens(sql, 0, "", () => false, dialect)
}

/**
 * Reads the tokens from the offset `from` on, where a token starts. `before` is what `wordBefore`
 * gives there. It stops at the end of the text, or before a token for which `isKnown` is true: it
 * receives the offset of that token, and what `wordBefore` gives there. See `hasLastingEffects` for
 * the texts that cannot be read from their middle.
 */
export function readTokens(
  sql: string,
  from: number,
  before: string,
  isKnown: (start: number, before: string) => boolean,
  dialect: Dialect,
): Token[] {
  // Read once: the loop runs for each token of a text that can be long.
  const {
    lineComment,
    nestedComments,
    stringStart,
    hasEscapes,
    dollarQuotes,
    quotedNameStart,
    positionalParameter,
    namedParameter,
    operatorCharacters,
    operator,
    variable,
    executedComment,
    delimiterCommand,
    isKeyword,
  } = dialect.lexical
  const tokens: Token[] = []
  let start = from
  // The last token that is neither space nor comment, in lower case when it is a word.
  let previous = before
  // 'a' 'b' on two lines is one string: after E'a', 'b' has backslash escapes too.
  let afterEscapeString = false
  let lineBreakSince = false
  // What a command chose to end the statements, or null as long as `;` does.
  let delimiter: string | null = null
  let isInExecutedComment = false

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

    if (delimiter !== null && isDelimiterAt(sql, start, delimiter)) {
      add("delimiter", start + delimiter.length)
      continue
    }

    end = match(lineComment, sql, start)
    if (end !== -1) {
      add("line-comment", end)
      continue
    }

    if (sql.startsWith("/*", start)) {
      end = executedComment === null ? -1 : match(executedComment, sql, start)
      if (end !== -1) {
        add("punctuation", end)
        isInExecutedComment = true
        continue
      }
      add("block-comment", endOfBlockComment(sql, start, nestedComments))
      continue
    }

    end = match(stringStart, sql, start)
    if (end !== -1) {
      const opening = sql.slice(start, end)
      const quote = sql.charAt(end - 1)
      const continues: boolean = afterEscapeString && lineBreakSince && opening === quote
      const escapes: boolean = continues || hasEscapes(opening)
      add("string", escapes ? endOfEscaped(sql, end, quote) : endOfQuoted(sql, end, quote))
      afterEscapeString = escapes
      continue
    }

    end = match(quotedNameStart, sql, start)
    if (end !== -1) {
      add("quoted-identifier", endOfQuoted(sql, end, sql.charAt(end - 1)))
      continue
    }

    if (
      delimiterCommand !== null &&
      (previous === "" || previous === ";" || previous === delimiter) &&
      startsLine(sql, start)
    ) {
      delimiterCommand.lastIndex = start
      const command = delimiterCommand.exec(sql)
      if (command !== null) {
        const chosen = command[1] ?? ";"
        delimiter = chosen === ";" ? null : chosen
        add("line-comment", start + command[0].length)
        continue
      }
    }

    end = match(word, sql, start)
    if (end !== -1) {
      end = endBeforeDelimiter(sql, start, end, delimiter)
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

    end = variable === null ? -1 : match(variable, sql, start)
    if (end !== -1) {
      add("variable", endBeforeDelimiter(sql, start, end, delimiter))
      continue
    }

    end = match(positionalParameter, sql, start)
    if (end !== -1) {
      add("positional-parameter", end)
      continue
    }

    end = dollarQuotes ? match(dollarQuote, sql, start) : -1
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
      const ends = delimiterCommand !== null && delimiter === null && sql[start] === ";"
      add(ends ? "delimiter" : "punctuation", end)
      continue
    }

    if (isInExecutedComment && sql.startsWith("*/", start)) {
      add("punctuation", start + 2)
      isInExecutedComment = false
      continue
    }

    end =
      operator === null
        ? endOfOperator(sql, start, operatorCharacters, lineComment)
        : match(operator, sql, start)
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

/** Whether a token opens or closes a comment that the server runs. */
export function isCommentMark({ kind, text }: Token): boolean {
  return kind === "punctuation" && (text === "*/" || text.startsWith("/*"))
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
