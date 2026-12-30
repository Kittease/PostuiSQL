// The first rows of a file as the table would receive them, with what is wrong in each cell.
import { truncate, widthOf } from "tui"
import { type Column, defaultSettings, type Row, visible } from "../../core/index.ts"
import type { CellCheck } from "../../db/import-check.ts"
import type { TypeRegistry } from "../../pg/types/index.ts"
import type { DialogBody } from "../components/dialog.ts"
import { type Area, put } from "../draw.ts"
import { cellRenderer, cellWidth, fitCell } from "../grid/cells.ts"
import { columnOf, type GridColumn } from "../grid/columns.ts"
import type { Theme } from "../theme.ts"

/** How many rows are shown and checked before the import. */
export const previewedRows = 5

/** Marks a value that cannot be imported, so that it does not depend on colours. */
const wrongMark = "✗ "

/** The widest a value gets. */
const maxValueWidth = 24

/** The widest the name of a column gets. */
const maxNameWidth = 24

const gap = 2

/** A value that its column cannot take. */
export interface CellProblem {
  /** From 1, without the header. */
  readonly row: number
  readonly column: string
  /** What is wrong, in a sentence. */
  readonly message: string
}

/** Checks the first rows, in the order they are read. */
export function problemsIn(
  rows: readonly Row[],
  columns: readonly Column[],
  checks: readonly CellCheck[],
): readonly CellProblem[] {
  const problems: CellProblem[] = []
  for (const [index, row] of rows.slice(0, previewedRows).entries()) {
    for (const [position, column] of columns.entries()) {
      const message = checks[position]?.(row[position] ?? null) ?? null
      if (message !== null) {
        problems.push({ row: index + 1, column: column.name, message })
      }
    }
  }
  return problems
}

/**
 * The first rows, turned on their side: a line for each column of the table and a column for each
 * row, since a table often has more columns than a screen can show. The rows that do not fit in
 * the width are left out.
 *
 * @param theme any theme: it does not change the width of a value.
 */
export function previewBody(
  rows: readonly Row[],
  columns: readonly Column[],
  problems: readonly CellProblem[],
  types: TypeRegistry,
  theme: Theme,
): DialogBody {
  const shown = rows.slice(0, previewedRows)
  const render = cellRenderer(defaultSettings.ui.nullText)
  const lines = columns.map((column): GridColumn => {
    const { kind } = types.codec(column.typeOid)
    return columnOf(column.name, kind, { primary: false, foreign: false })
  })
  const isWrong = (row: number, column: string) =>
    problems.some((problem) => problem.row === row && problem.column === column)

  const nameWidth = Math.min(
    maxNameWidth,
    Math.max(widthOf("Column"), ...columns.map(({ name }) => widthOf(visible(name)))),
  )
  const widths = shown.map((row, index) => {
    const cells = lines.map((line, position) => {
      const width = cellWidth(render(row[position] ?? null, line, theme))
      return width + (isWrong(index + 1, line.name) ? widthOf(wrongMark) : 0)
    })
    return Math.min(maxValueWidth, Math.max(widthOf(titleOf(index)), ...cells))
  })

  function draw(area: Area, first: number): void {
    const { rect } = area
    const { background: bg, muted, error } = area.theme
    for (let line = 0; line < rect.rows; line++) {
      const position = first + line - 1
      const column = lines[position]
      const header = column === undefined
      const name = header ? "Column" : visible(column.name)
      put(area, 0, line, truncate(name, nameWidth), header ? { fg: muted, bg } : { bg })
      let x = nameWidth + gap
      for (const [index, row] of shown.entries()) {
        const width = Math.min(widths[index] ?? 0, rect.columns - x)
        // A cell cut to a few characters says nothing, except when it is the only one.
        if (width < (widths[index] ?? 0) && index > 0) {
          break
        }
        if (header) {
          put(area, x, line, titleOf(index), { fg: muted, bg })
        } else {
          const wrong = isWrong(index + 1, column.name)
          const start = wrong ? put(area, x, line, wrongMark, { fg: error, bg, bold: true }) : x
          const look = fitCell(render(row[position] ?? null, column, area.theme), x + width - start)
          const { text, tail, color, italic } = look
          const end = put(area, start, line, text, { fg: wrong ? error : color, bg, italic })
          put(area, end, line, tail, { fg: muted, bg })
        }
        x += width + gap
      }
    }
  }

  return {
    columns: widths.reduce((sum, width) => sum + gap + width, nameWidth),
    rows: lines.length + 1,
    draw,
  }
}

function titleOf(index: number): string {
  return `Row ${index + 1}`
}
