// The colours of a chart, and the names that go with them.
import { type Color, truncate, widthOf } from "tui"
import { type Area, put } from "../draw.ts"
import type { Theme } from "../theme.ts"

/** The colour of a series by its position. It starts again when there are more series. */
export function seriesColor(theme: Theme, index: number): Color {
  return theme.series[index % theme.series.length] ?? theme.focus
}

/** A name in a legend. */
export interface LegendEntry {
  /** The colour of its square, or null for a remark without a square. */
  readonly color: Color | null
  readonly text: string
}

const square = "■ "
const gap = 2
const longestName = 24

function widthOfEntry(entry: LegendEntry): number {
  return widthOf(entry.text) + (entry.color === null ? 0 : widthOf(square))
}

function wrapEntries(entries: readonly LegendEntry[], columns: number): LegendEntry[][] {
  const lines: LegendEntry[][] = []
  let used = 0
  for (const entry of entries) {
    const width = widthOfEntry(entry)
    const line = lines.at(-1)
    if (line === undefined || used + gap + width > columns) {
      lines.push([entry])
      used = width
    } else {
      line.push(entry)
      used += gap + width
    }
  }
  return lines
}

/** Arranges a legend in at most `rows` lines. What does not fit is counted: `+3 more`. */
export function legendLines(
  entries: readonly LegendEntry[],
  columns: number,
  rows: number,
): readonly (readonly LegendEntry[])[] {
  if (columns < 4) {
    return []
  }
  // An entry takes at least 3 columns with its gap: do not try more than could ever fit.
  const possible = Math.min(entries.length, Math.ceil((columns * rows) / 3) + 1)
  const short = entries.slice(0, possible).map(({ color, text }): LegendEntry => {
    const room = Math.min(longestName, columns - (color === null ? 0 : widthOf(square)))
    return { color, text: truncate(text, Math.max(0, room)) }
  })
  for (let count = possible; count > 0; count--) {
    const hidden = entries.length - count
    const more: LegendEntry[] = hidden === 0 ? [] : [{ color: null, text: `+${hidden} more` }]
    const lines = wrapEntries([...short.slice(0, count), ...more], columns)
    if (lines.length <= rows && more.every((entry) => widthOfEntry(entry) <= columns)) {
      return lines
    }
  }
  return []
}

/** Writes the lines of a legend from a row of the area. */
export function drawLegend(
  area: Area,
  row: number,
  lines: readonly (readonly LegendEntry[])[],
): void {
  for (const [index, line] of lines.entries()) {
    let column = 0
    for (const { color, text } of line) {
      if (color !== null) {
        column = put(area, column, row + index, square, { fg: color })
      }
      const style = { fg: color === null ? area.theme.muted : area.theme.text }
      column = put(area, column, row + index, text, style) + gap
    }
  }
}
