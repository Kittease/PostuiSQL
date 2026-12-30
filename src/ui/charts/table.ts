// A small table: the first rows of a result, without a cursor.
import { type Color, truncate, widthOf } from "tui"
import { type Area, put } from "../draw.ts"
import type { ChartData } from "./data.ts"
import { formatNumber } from "./numbers.ts"
import type { TableColumn } from "./table-data.ts"

const gap = 2
/** Text columns are not narrowed below this width. */
const narrowestText = 6
/** The fewest columns of a table that says something. */
const fewestColumns = 4

function widest(texts: readonly (string | null)[]): number {
  return texts.reduce((most: number, text) => Math.max(most, widthOf(text ?? "NULL")), 0)
}

/** The width of the first columns, as many as fit in `available`. */
function widthsOf(columns: readonly TableColumn[], shown: number, available: number): number[] {
  const wanted: number[] = []
  const least: number[] = []
  let used = -gap
  for (const { name, numeric, texts } of columns) {
    const values = widest(texts.slice(0, shown))
    const width = Math.max(values, widthOf(name), 1)
    // Numbers are not cut, only their heading.
    const minimum = Math.min(width, Math.max(numeric ? values : 0, narrowestText))
    if (used + gap + minimum > available) {
      break
    }
    used += gap + minimum
    wanted.push(width)
    least.push(minimum)
  }
  if (wanted.length === 0) {
    return [available]
  }
  // What is left over is shared, first by the columns that need the least of it.
  const widths = [...least]
  let left = available - used
  const order = wanted
    .map((width, index) => ({ index, need: width - (least[index] ?? 0) }))
    .sort((a, b) => a.need - b.need || a.index - b.index)
  for (const [position, { index, need }] of order.entries()) {
    const extra = Math.min(need, Math.floor(left / (order.length - position)))
    widths[index] = (least[index] ?? 0) + extra
    left -= extra
  }
  return widths
}

/**
 * Draws the first rows of a result under the names of their columns. A last line counts the rows
 * and the columns that do not fit: `+12 more`. Returns false, and draws nothing, when not even one
 * row fits.
 */
export function drawTable(area: Area, data: ChartData): boolean {
  const { theme, rect } = area
  const { table } = data
  if (table === null || rect.columns < fewestColumns) {
    return false
  }
  const { columns, rowCount } = table
  const prepared = columns[0]?.texts.length ?? 0
  const room = rect.rows - 1
  let shown = Math.min(prepared, room)
  let widths = widthsOf(columns, shown, rect.columns)
  if (shown < rowCount || widths.length < columns.length) {
    // The last line says what is missing.
    shown = Math.min(prepared, room - 1)
    widths = widthsOf(columns, shown, rect.columns)
  }
  if (shown < 1) {
    return false
  }

  const notes: string[] = []
  if (shown < rowCount) {
    notes.push(`+${formatNumber(rowCount - shown, 0)} more`)
  }
  const hidden = columns.length - widths.length
  if (hidden > 0) {
    notes.push(`${hidden} ${hidden === 1 ? "column" : "columns"} hidden`)
  }
  // From the longest: what is missing is said even in a narrow area.
  const [first = ""] = notes
  const wordings = [notes.join(" · "), `${first} · +${hidden} cols`, first]
  const note = wordings.find((one) => widthOf(one) <= rect.columns) ?? first
  if (shown < rowCount && widthOf(note) > rect.columns) {
    return false
  }

  let left = 0
  for (const [index, width] of widths.entries()) {
    const column = columns[index]
    if (column === undefined) {
      break
    }
    const cell = (row: number, text: string, color: Color, bold: boolean) => {
      const cut = truncate(text, width)
      put(area, left + (column.numeric ? width - widthOf(cut) : 0), row, cut, { fg: color, bold })
    }
    cell(0, column.name, theme.text, true)
    for (const [row, text] of column.texts.slice(0, shown).entries()) {
      cell(row + 1, text ?? "NULL", text === null ? theme.muted : theme.text, false)
    }
    left += width + gap
  }
  put(area, 0, shown + 1, truncate(note, rect.columns), { fg: theme.muted })
  return true
}
