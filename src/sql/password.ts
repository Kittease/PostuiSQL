// Finds the statements that seem to hold a password: they are neither kept in the history nor shown
// in the list of sessions.
import type { Dialect } from "../core/index.ts"
import { type Token, tokenize } from "./tokenizer.ts"

/** A password in a connection string, or in the SQL of a function body. */
const passwordInString = /passw(?:or)?d\s*[=']|:\/\/[^\s/@]*:[^\s@]*@/i

function isSpace({ kind }: Token): boolean {
  return kind === "whitespace" || kind === "line-comment" || kind === "block-comment"
}

/**
 * Whether a statement seems to hold a password, as `ALTER ROLE ada PASSWORD '...'` does. It must
 * then not be written to the disk, nor shown when somebody else ran it. A password that nothing
 * names, as in `VALUES ('...')`, is not found.
 */
export function hasPassword(sql: string, dialect: Dialect): boolean {
  // The last two words or symbols, without operators: in `password = '...'` the name still counts.
  let word = ""
  let previous = ""
  for (const token of tokenize(sql, dialect)) {
    if (isSpace(token)) {
      continue
    }
    const { kind, text } = token
    if (kind === "string") {
      if (dialect.words.precedesPassword(word, previous) || passwordInString.test(text)) {
        return true
      }
      word = ""
      previous = ""
    } else if (kind !== "operator") {
      previous = word
      word = text
    }
  }
  return false
}
