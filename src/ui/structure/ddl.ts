// The SQL that creates a table, in colours, on as many rows as it needs.
import { type Engine, visibleLines } from "../../core/index.ts"
import type { Line, LineReader, Span, Tone } from "../detail/lines.ts"
import { WrappedRows } from "../detail/rows.ts"
import { RowScroll, type ScrollView } from "../detail/scroll.ts"
import { Highlighter, type SyntaxToken } from "../editor/highlight.ts"

/** A tab is always that wide, as in the values of cells. */
const tab = "    "

/** The empty columns before the other rows of a line that needs several, after its own. */
const hanging = 4

function toneOf(syntax: SyntaxToken): Tone {
  switch (syntax) {
    case "keyword":
      return "word"
    case "comment":
      return "faded"
    case "parameter":
      return "key"
    default:
      return syntax
  }
}

/** Reads the lines of an SQL text, with the colours of the editor. */
export class SqlLines implements LineReader {
  readonly #lines: readonly string[]
  readonly #highlighter: Highlighter
  #at = 0

  /**
   * @param lines without control characters.
   * @param engine that of the table.
   */
  constructor(lines: readonly string[], engine: Engine) {
    this.#lines = lines
    this.#highlighter = new Highlighter(() => engine)
  }

  next(): Line | null {
    const number = this.#at
    if (number >= this.#lines.length) {
      return null
    }
    this.#at++
    const line = this.#lines[number] ?? ""
    const indent = line.length - line.trimStart().length
    const spans: Span[] = []
    let from = indent
    const take = (end: number, tone: Tone) => {
      if (end > from) {
        spans.push({ text: line.slice(from, end), tone })
        from = end
      }
    }
    for (const { start, end, syntax } of this.#highlighter.spans(this.#lines, number)) {
      take(start, "plain")
      take(end, toneOf(syntax))
    }
    take(line.length, "plain")
    return { indent, hanging: indent + hanging, spans }
  }
}

/** The SQL of a table, and the part of it in view. */
export class Ddl {
  /** As the catalog gives it. This is what is copied. */
  readonly text: string
  readonly scroll: RowScroll
  #view: ScrollView = { first: 0, rows: [], count: 0 }

  constructor(text: string, engine: Engine) {
    this.text = text
    const lines = visibleLines(text.trimEnd()).replaceAll("\t", tab).split("\n")
    const rowsFor = (width: number) => new WrappedRows(new SqlLines(lines, engine), width)
    this.scroll = new RowScroll(text.length, rowsFor)
  }

  /**
   * The rows in view the last time it was shown, such as `1-12 of 30`, or nothing before. The count
   * of a very long text comes once its end was seen.
   */
  get position(): string {
    const { first, rows, count } = this.#view
    if (rows.length === 0) {
      return ""
    }
    const shown = `${first + 1}-${first + rows.length}`
    return count === null ? `${shown}, more below` : `${shown} of ${count}`
  }

  /** Fits the text in a place of that size. */
  show(width: number, page: number): ScrollView {
    this.#view = this.scroll.show(width, page)
    return this.#view
  }
}
