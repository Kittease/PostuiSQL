// Which part of each line has which colour. The tokenizer needs the whole text, because a string
// or a comment can start many lines above: the tokens are kept until the text changes.
import { type Token, tokenize } from "../../sql/tokenizer.ts"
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
}

/** The colours of the lines of one SQL text at a time. */
export class Highlighter implements SyntaxHighlighter {
  #lines: readonly string[] = []
  #tokens: readonly Token[] = []
  /** The offset of each line in the text. */
  #starts: readonly number[] = []

  /**
   * The coloured parts of `lines[line]`, from left to right. The text is only read again when
   * `lines` is another array, as it is after each edit of a `TextBuffer`.
   */
  spans(lines: readonly string[], line: number): SyntaxSpan[] {
    if (lines !== this.#lines) {
      this.#read(lines)
    }
    const from = this.#starts[line] ?? 0
    const length = lines[line]?.length ?? 0
    if (length === 0) {
      return []
    }
    const spans: SyntaxSpan[] = []
    for (let index = this.#firstTokenAfter(from); index < this.#tokens.length; index++) {
      const token = this.#tokens[index]
      if (token === undefined || token.start >= from + length) {
        break
      }
      const syntax = syntaxOf(token, this.#tokens[index + 1])
      if (syntax !== null) {
        const start = Math.max(0, token.start - from)
        spans.push({ start, end: Math.min(length, token.end - from), syntax })
      }
    }
    return spans
  }

  #read(lines: readonly string[]): void {
    const starts: number[] = []
    let offset = 0
    for (const line of lines) {
      starts.push(offset)
      offset += line.length + 1
    }
    this.#lines = lines
    this.#starts = starts
    this.#tokens = tokenize(lines.join("\n"))
  }

  /** The index of the first token that ends after `offset`. */
  #firstTokenAfter(offset: number): number {
    let low = 0
    let high = this.#tokens.length
    while (low < high) {
      const middle = (low + high) >> 1
      if ((this.#tokens[middle]?.end ?? 0) > offset) {
        high = middle
      } else {
        low = middle + 1
      }
    }
    return low
  }
}
