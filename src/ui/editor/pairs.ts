// The brackets and the quotes that go in pairs: when one that is typed is closed at once, when it is
// already there, and when both go. Typing a text to its end gives that text, with pairs or without.
import { type Token, tokenAfter } from "../../sql/tokenizer.ts"
import type { TextBuffer } from "./buffer.ts"
import { indexAt } from "./graphemes.ts"

/**
 * What typing a character does besides inserting it: `closing` follows it (`close`), or the cursor
 * only goes past the same character (`pass`).
 */
export type PairedTyping =
  { readonly kind: "close"; readonly closing: string } | { readonly kind: "pass" }

/** Braces are left out: outside a string, no server gives them a closing one. */
const brackets: ReadonlyMap<string, string> = new Map([
  ["(", ")"],
  ["[", "]"],
])

/** What quotes a name for some servers, and means nothing for the others. */
export const backtick = "`"

function isQuote(character: string): boolean {
  return character === "'" || character === '"' || character === backtick
}

/** The bracket that `closing` closes, or undefined when it closes none. */
function openingOf(closing: string): string | undefined {
  for (const [opening, closed] of brackets) {
    if (closed === closing) {
      return opening
    }
  }
  return undefined
}

function isQuoted({ kind }: Token): boolean {
  return kind === "string" || kind === "quoted-identifier"
}

/** Whether what is typed at `offset`, after the start of a token, is in a string or a comment. */
function isInside(token: Token, offset: number): boolean {
  switch (token.kind) {
    case "line-comment":
      return true
    case "string":
    case "quoted-identifier":
    case "block-comment":
      return offset < token.end || !token.closed
    default:
      return false
  }
}

/** The token that ends at `offset` or goes on there, or undefined at the start of the text. */
function tokenBefore(tokens: readonly Token[], offset: number): Token | undefined {
  const token = tokens[tokenAfter(tokens, offset - 1)]
  return token !== undefined && token.start < offset ? token : undefined
}

/** How many brackets are open at the end of one side of the statement, going by `step`. */
function unmatched(
  tokens: readonly Token[],
  from: number,
  step: 1 | -1,
  counted: string,
  matching: string,
): number {
  let open = 0
  let inner = 0
  for (let index = from; index >= 0 && index < tokens.length; index += step) {
    const text = tokens[index]?.text
    if (text === ";") {
      break
    }
    if (text === matching) {
      inner++
    } else if (text === counted && inner > 0) {
      inner--
    } else if (text === counted) {
      open++
    }
  }
  return open
}

/**
 * Whether the brackets that are open before `offset` in the statement all have a closing one after
 * it. Otherwise the one after the cursor is for another bracket.
 */
function areClosed(
  tokens: readonly Token[],
  offset: number,
  opening: string,
  closing: string,
): boolean {
  const next = tokenAfter(tokens, offset)
  const before = unmatched(tokens, next - 1, -1, opening, closing)
  return before <= unmatched(tokens, next, 1, closing, opening)
}

/**
 * Gives the tokens of the text as it is, or null when `character` is not paired in it, as a backtick
 * in the SQL of PostgreSQL. It is only called for the keys that need it, since the text may have to
 * be read.
 */
export type PairTokens = (character: string) => readonly Token[] | null

/** What typing `character` at the cursor does, or null when it is only inserted. */
export function pairedTyping(
  buffer: TextBuffer,
  tokensOf: PairTokens,
  character: string,
): PairedTyping | null {
  const closing = isQuote(character) ? character : brackets.get(character)
  const opening = openingOf(character)
  const tokens = closing === undefined && opening === undefined ? null : tokensOf(character)
  if (tokens === null) {
    return null
  }
  const { cursor } = buffer
  const line = buffer.lines[cursor.line] ?? ""
  const next = line.charAt(indexAt(line, cursor.column))
  const offset = buffer.offsetAt(cursor)
  const before = tokenBefore(tokens, offset)
  if (before !== undefined && isInside(before, offset)) {
    // The quote that ends the string, and not one that is a part of it.
    const isEnd =
      isQuoted(before) && before.closed && before.end === offset + 1 && next === character
    return isEnd && isQuote(character) ? { kind: "pass" } : null
  }
  if (opening !== undefined) {
    const isThere = next === character && areClosed(tokens, offset, opening, character)
    return isThere ? { kind: "pass" } : null
  }
  if (before !== undefined && isQuoted(before) && before.text.endsWith(character)) {
    // Doubled, a quote is a part of the string: 'it''s'.
    return null
  }
  return closing !== undefined && /^\s?$/.test(next) ? { kind: "close", closing } : null
}

/** A string or a quoted name with nothing in it, whatever its prefix. */
const emptyQuotes = /^(?:[a-z]|u&)?(?:''|""|``)$/i

/** Whether the cursor is between the two sides of a pair with nothing in it. */
export function isInEmptyPair(buffer: TextBuffer, tokensOf: PairTokens): boolean {
  const { cursor } = buffer
  const line = buffer.lines[cursor.line] ?? ""
  const index = indexAt(line, cursor.column)
  const previous = line.charAt(index - 1)
  const next = line.charAt(index)
  const closing = isQuote(previous) ? previous : brackets.get(previous)
  const tokens = closing === undefined || next !== closing ? null : tokensOf(previous)
  if (closing === undefined || tokens === null) {
    return false
  }
  const offset = buffer.offsetAt(cursor)
  const before = tokenBefore(tokens, offset)
  if (before === undefined) {
    return false
  }
  if (isQuote(previous)) {
    return isQuoted(before) && before.end === offset + 1 && emptyQuotes.test(before.text)
  }
  return !isInside(before, offset) && areClosed(tokens, offset, previous, closing)
}
