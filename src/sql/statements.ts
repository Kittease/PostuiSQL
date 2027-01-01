// Splits SQL into statements and tells what each one does, from its text alone: nothing here knows
// what a function, a view or a prepared statement does when it runs.
import type { Classification, Dialect } from "../core/dialect.ts"
import { type Token, tokenize } from "./tokenizer.ts"

/** One statement of a longer text. Offsets are those of that text. */
export interface Statement extends Classification {
  /** The statement without its semicolon, nor the spaces and comments around it. */
  text: string
  /** Offset of the first character of `text`. */
  start: number
  /** Offset just after the last character of `text`. */
  end: number
  /** Offset just after the semicolon, or `end` when there is none. */
  stop: number
}

/** Tells whether every string, quoted name, comment and parenthesis is closed. */
function isComplete(tokens: Token[]): boolean {
  let depth = 0
  for (const token of tokens) {
    if (!token.closed) return false
    if (token.text === "(") depth += 1
    else if (token.text === ")") depth -= 1
    if (depth < 0) return false
  }
  return depth === 0
}

/** Splits SQL into its statements. What holds only spaces and comments is not a statement. */
export function splitStatements(sql: string, dialect: Dialect): Statement[] {
  const statements: Statement[] = []
  const changesDelimiter = dialect.lexical.delimiterCommand !== null
  // Those of the current statement, from its first word on.
  let tokens: Token[] = []
  let words: string[] = []
  // How many of `tokens` there are up to the last word: spaces and comments may follow it.
  let length = 0
  let depth = 0

  function finish(semicolon?: Token): void {
    const own = tokens.slice(0, length)
    const first = own[0]
    const last = own[length - 1]
    if (first && last) {
      const found = dialect.classify(words)
      statements.push({
        ...found,
        // Wrapping `SELECT 1) AS a, (SELECT 2` would turn an error into another query.
        wrappable: found.wrappable && isComplete(own),
        risks: [...new Set(found.risks)],
        text: sql.slice(first.start, last.end),
        start: first.start,
        end: last.end,
        stop: semicolon?.end ?? last.end,
      })
    }
    tokens = []
    words = []
    length = 0
    depth = 0
  }

  for (const token of tokenize(sql, dialect)) {
    const ends = changesDelimiter ? token.kind === "delimiter" : token.text === ";"
    // What was chosen in place of `;` ends a statement whatever it holds.
    if (ends && (depth <= 0 || token.text !== ";")) {
      finish(token)
      continue
    }
    const isWord =
      token.kind !== "whitespace" && token.kind !== "line-comment" && token.kind !== "block-comment"
    if (!isWord && words.length === 0) continue
    tokens.push(token)
    if (!isWord) continue
    length = tokens.length
    words.push(token.text.toLowerCase())
    depth += dialect.nesting(words, depth)
  }
  finish()
  return statements
}

/**
 * Returns the statement to run when the cursor is at `offset`, or undefined when there is none.
 *
 * Between two statements it is the next one, whose leading comments the cursor may be on, except
 * on the line where the previous one ends. After the last statement it is the last one.
 */
export function statementAt(sql: string, offset: number, dialect: Dialect): Statement | undefined {
  const statements = splitStatements(sql, dialect)
  const index = indexOfStatementAt(statements, sql, offset)
  return index === -1 ? undefined : statements[index]
}

/** The index in `statements`, which are those of `sql`, of what `statementAt` returns, or -1. */
export function indexOfStatementAt(
  statements: readonly Statement[],
  sql: string,
  offset: number,
): number {
  const next = statements.findIndex((statement) => statement.start > offset)
  const previous = (next === -1 ? statements.length : next) - 1
  if (next === -1 || previous === -1) return Math.max(next, previous)
  const isAfter = /[\n\r]/.test(sql.slice(statements[previous]?.stop ?? 0, offset))
  return isAfter ? next : previous
}
