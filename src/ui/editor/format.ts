// What the `=` operator does to the text of the editor.
import type { Dialect } from "../../core/index.ts"
import { formatLines } from "../../sql/format.ts"
import { splitStatements } from "../../sql/statements.ts"
import type { Range, TextBuffer } from "./buffer.ts"

/** Formats the whole lines of `lines`, in one edit. The other lines stay as they are. */
export function formatInBuffer(buffer: TextBuffer, lines: Range, dialect: Dialect): void {
  const first = lines.start.line
  const last = lines.end.line
  const range: Range = {
    start: { line: first, column: 0 },
    end: { line: last, column: buffer.lineLength(last) },
  }
  buffer.replace(range, formatLines(buffer.text, first, last, dialect))
}

/**
 * The lines of every statement that has a part in `lines`, from its first word to its semicolon.
 * Lines without a statement, such as a comment between two of them, are kept as they are given.
 */
export function statementLines(buffer: TextBuffer, lines: Range, dialect: Dialect): Range {
  const from = buffer.offsetAt({ line: lines.start.line, column: 0 })
  const to = buffer.offsetAt({
    line: lines.end.line,
    column: buffer.lineLength(lines.end.line),
  })
  const touched = splitStatements(buffer.text, dialect).filter(
    (statement) => statement.start < to && statement.stop > from,
  )
  const start = Math.min(from, touched.at(0)?.start ?? from)
  const stop = Math.max(to, touched.at(-1)?.stop ?? to)
  const last = buffer.positionAt(stop).line
  return {
    start: { line: buffer.positionAt(start).line, column: 0 },
    end: { line: last, column: buffer.lineLength(last) },
  }
}
