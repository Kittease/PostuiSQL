// The SQL of the review, as lines to lay out. Nothing of it is left out or shortened: what is on the
// screen is what runs.
import { type Dialect, visible } from "../../core/index.ts"
import { type TokenKind, tokenize } from "../../sql/tokenizer.ts"
import type { Line, LineReader, Span, Tone } from "../detail/lines.ts"
import { WrappedRows } from "../detail/rows.ts"
import { RowScroll } from "../detail/scroll.ts"

/** The empty columns before the other rows of a line that needs several. */
const hanging = 4

function toneOf(kind: TokenKind): Tone {
  return kind === "keyword" ? "word" : kind === "string" || kind === "number" ? kind : "plain"
}

/** The lines of one statement, with their colours. */
function linesOf(sql: string, dialect: Dialect): Line[] {
  const lines: Line[] = []
  let spans: Span[] = []
  let plain = ""
  const endPlain = () => {
    if (plain !== "") {
      spans.push({ text: plain, tone: "plain" })
      plain = ""
    }
  }
  for (const { kind, text } of tokenize(sql, dialect)) {
    const tone = toneOf(kind)
    for (const [index, part] of text.split("\n").entries()) {
      if (index > 0) {
        endPlain()
        lines.push({ indent: 0, hanging, spans })
        spans = []
      }
      if (tone === "plain") {
        plain += visible(part)
      } else if (part !== "") {
        endPlain()
        spans.push({ text: visible(part), tone })
      }
    }
  }
  endPlain()
  lines.push({ indent: 0, hanging, spans })
  return lines
}

/** Reads the lines of statements one after the other, with an empty line between two. */
export class ScriptLines implements LineReader {
  readonly #statements: readonly string[]
  readonly #dialect: Dialect
  #statement = 0
  #lines: readonly Line[] = []
  #line = 0

  constructor(statements: readonly string[], dialect: Dialect) {
    this.#statements = statements
    this.#dialect = dialect
  }

  next(): Line | null {
    if (this.#line >= this.#lines.length) {
      // Checked first: the native binary does not read past the end of an array.
      if (this.#statement >= this.#statements.length) {
        return null
      }
      const sql = this.#statements[this.#statement] ?? ""
      const lines = linesOf(sql, this.#dialect)
      this.#lines = this.#statement === 0 ? lines : [{ indent: 0, hanging: 0, spans: [] }, ...lines]
      this.#statement++
      this.#line = 0
    }
    // A statement has at least one line.
    const line = this.#lines[this.#line] ?? null
    this.#line++
    return line
  }
}

/** Statements shown one below the other, and the part of them in view. */
export class Script {
  readonly statements: readonly string[]
  readonly scroll: RowScroll
  readonly #firstLines: readonly number[]

  constructor(statements: readonly string[], dialect: Dialect) {
    const length = statements.reduce((sum, sql) => sum + sql.length, 0)
    const rowsFor = (width: number) => new WrappedRows(new ScriptLines(statements, dialect), width)
    this.statements = statements
    this.scroll = new RowScroll(length, rowsFor)
    this.#firstLines = firstLines(statements)
  }

  /** The place of the statement that starts on a line, or -1. */
  indexAt(line: number): number {
    return this.#firstLines.indexOf(line)
  }

  /** Puts the start of a statement at the top. */
  goTo(index: number): void {
    this.scroll.goToLine(this.#firstLines[index] ?? 0)
  }
}

/** The number of the first line of each statement, from 0, as `ScriptLines` reads them. */
export function firstLines(statements: readonly string[]): number[] {
  const first: number[] = []
  let line = 0
  for (const sql of statements) {
    first.push(line)
    line += sql.split("\n").length + 1
  }
  return first
}
