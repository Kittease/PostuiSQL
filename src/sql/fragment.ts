// Checks a piece of SQL typed in a form, such as a type, a default or a condition. A server takes no
// parameter there, so the text is written in the statement as it is: it must not reach past its place.
import type { Dialect } from "../core/dialect.ts"
import { closingQuote, isCommentMark, readTokens, type Token } from "./tokenizer.ts"

/** What closes the string or the quoted name that a token opens. */
function closingOf({ text }: Token): string {
  const opening = /\$[^$]*\$|['"`[]/.exec(text)?.[0] ?? "'"
  return closingQuote(opening)
}

/** What is wrong with a token alone, or null. */
function tokenProblem(token: Token): string | null {
  const { kind, text, closed } = token
  if (isCommentMark(token)) {
    return `The server runs what is in a comment that starts with ${text}. Write it without the comment.`
  }
  switch (kind) {
    case "line-comment":
    case "block-comment":
      return "A comment cannot be written here. Remove it."
    case "string":
      return closed ? null : `A string is not closed. Write ${closingOf(token)} where it ends.`
    case "quoted-identifier":
      return closed ? null : `A quoted name is not closed. Write ${closingOf(token)} where it ends.`
    case "punctuation":
    case "delimiter":
      return text === ";"
        ? "A semicolon ends the statement, and this is only a part of it. Remove it."
        : null
    default:
      return null
  }
}

/**
 * Tells what stops a piece of SQL from being written inside a statement: null, or a sentence for the
 * user about the first problem. The piece is a type, a default, a condition or an expression.
 *
 * It only checks that the piece stays in its place. Whether it means something, and whether a comma
 * can be there, is left to the server.
 */
export function fragmentProblem(sql: string, dialect: Dialect): string | null {
  if (sql.trim() === "") return "This SQL is empty. Write at least one word."

  // Read as what follows a parenthesis, because it never starts a statement: a column can be named
  // `delimiter`, which is a command at the start of one.
  const tokens = readTokens(sql, 0, "(", () => false, dialect)
  // What closes each bracket that is open, the last one at the end.
  const closings: string[] = []
  for (const token of tokens) {
    const problem = tokenProblem(token)
    if (problem !== null) return problem
    if (token.kind !== "punctuation") continue

    const { text } = token
    if (text === "(") closings.push(")")
    else if (text === "[") closings.push("]")
    else if (text === ")" || text === "]") {
      const expected = closings.at(-1)
      if (expected === undefined) return `A ${text} closes nothing. Remove it, or open it before.`
      if (expected !== text) return `A ${text} is where a ${expected} was expected. Correct it.`
      closings.pop()
    }
  }
  const missing = closings.at(-1)
  if (missing === undefined) return null
  return `A ${missing === ")" ? "(" : "["} is not closed. Write ${missing} where it ends.`
}
