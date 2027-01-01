// Which part of each line has which colour. The tokenizer needs the whole text, because a string
// or a comment can start many lines above: the tokens are kept until the text changes.
import type { Engine } from "../../core/index.ts"
import { EditedTokens } from "../../sql/edited-tokens.ts"
import { type Token, tokenAfter } from "../../sql/tokenizer.ts"
import type { SyntaxColors } from "../theme.ts"

/** A token of the colours of SQL text. */
export type SyntaxToken = keyof SyntaxColors

/** A coloured part of a line, as indexes in its string. What no span covers is plain text. */
export interface SyntaxSpan {
  readonly start: number
  readonly end: number
  readonly syntax: SyntaxToken
}

function syntaxOf({ kind }: Token, next: Token | undefined): SyntaxToken | null {
  switch (kind) {
    case "keyword":
    case "string":
    case "number":
      return kind
    case "line-comment":
    case "block-comment":
      return "comment"
    case "positional-parameter":
    case "named-parameter":
      return "parameter"
    case "identifier":
    case "quoted-identifier":
      return next?.text === "(" ? "function" : null
    default:
      return null
  }
}

/** Finds the coloured parts of the lines of a text, whatever the text is written in. */
export interface SyntaxHighlighter {
  /** The coloured parts of `lines[line]`, from left to right. */
  spans: (lines: readonly string[], line: number) => readonly SyntaxSpan[]
  /** The tokens of a text in SQL, valid until it changes. Other languages have none. */
  tokens?: (lines: readonly string[]) => readonly Token[]
  /** Whether the SQL of the text has its names between backticks. Absent means that it has not. */
  quotesWithBackticks?: () => boolean
}

/** The colours of the lines of one SQL text at a time. */
export class Highlighter implements SyntaxHighlighter {
  readonly #currentEngine: () => Engine
  #text: EditedTokens
  /** The id of the engine whose dialect `#text` follows. */
  #engineId: string

  /** @param currentEngine gives the engine of the text, which changes with the connection. */
  constructor(currentEngine: () => Engine) {
    const { id, dialect } = currentEngine()
    this.#currentEngine = currentEngine
    this.#text = new EditedTokens(dialect)
    this.#engineId = id
  }

  #read(lines: readonly string[]): readonly Token[] {
    const { id, dialect } = this.#currentEngine()
    if (id !== this.#engineId) {
      this.#text = new EditedTokens(dialect)
      this.#engineId = id
    }
    return this.#text.read(lines)
  }

  /** The tokens of the text, valid until it changes: see `EditedTokens`. */
  tokens(lines: readonly string[]): readonly Token[] {
    return this.#read(lines)
  }

  quotesWithBackticks(): boolean {
    return this.#currentEngine().dialect.quoteIdentifier("a b").startsWith("`")
  }

  /**
   * The coloured parts of `lines[line]`, from left to right. The text is only read again when
   * `lines` is another array, as it is after each edit of a `TextBuffer`.
   */
  spans(lines: readonly string[], line: number): SyntaxSpan[] {
    const tokens = this.#read(lines)
    const from = this.#text.startOf(line)
    const length = lines[line]?.length ?? 0
    if (length === 0) {
      return []
    }
    const spans: SyntaxSpan[] = []
    for (let index = tokenAfter(tokens, from); index < tokens.length; index++) {
      const token = tokens[index]
      if (token === undefined || token.start >= from + length) {
        break
      }
      const syntax = syntaxOf(token, tokens[index + 1])
      if (syntax !== null) {
        const start = Math.max(0, token.start - from)
        spans.push({ start, end: Math.min(length, token.end - from), syntax })
      }
    }
    return spans
  }
}
