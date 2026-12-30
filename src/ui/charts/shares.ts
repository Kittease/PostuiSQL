// One horizontal bar cut in shares, in place of a pie chart.
import { type Color, truncate, widthOf } from "tui"
import { type Area, put, putMessage } from "../draw.ts"
import { drawRow, type Part } from "./blocks.ts"
import { type ChartData, foldSeries, type Series, totalOf } from "./data.ts"
import { onOneLine } from "./labels.ts"
import { drawLegend, type LegendEntry, legendLines, seriesColor } from "./legend.ts"
import { apportion, formatNumber, formatShort } from "./numbers.ts"

/** The fewest columns: a square, three columns of the name and its percentage. */
const fewestColumns = 12
const tallestBar = 3

/** What the bar is cut in: the categories, or the totals of the series when there are several. */
function partsOf(data: ChartData): readonly Series[] {
  const [first] = data.series
  const named = data.categories.some((name) => name !== "")
  if (data.series.length === 1 && first !== undefined && named) {
    return data.categories.map((name, index): Series => {
      return { name, values: [first.values[index] ?? null] }
    })
  }
  return data.series.map((one): Series => ({ name: one.name, values: [totalOf(one)] }))
}

/** Writes shares so that they add up to 100.0%. One too small to be written is `<0.1%`. */
export function percentages(sizes: readonly number[]): string[] {
  const tenths = apportion(sizes, 1000)
  return sizes.map((size, index) => {
    const share = tenths[index] ?? 0
    return share === 0 && size > 0 ? "<0.1%" : `${formatNumber(share / 10, 1)}%`
  })
}

/** Writes texts one under the other, aligned on the right. Returns the column after them. */
function putRight(
  area: Area,
  column: number,
  row: number,
  texts: readonly string[],
  color: Color,
): number {
  const width = texts.reduce((most, text) => Math.max(most, widthOf(text)), 0)
  for (const [index, text] of texts.entries()) {
    put(area, column + width - widthOf(text), row + index, text, { fg: color })
  }
  return column + width
}

/**
 * Draws the shares of a total, with their percentages below. When there are more parts than
 * colours, the smallest ones are added up. Returns false, and draws nothing, when the area is too
 * small.
 */
export function drawShares(area: Area, data: ChartData): boolean {
  const { theme, rect } = area
  const { columns, rows } = rect
  const all = partsOf(data)
  const negative = all.find((part) => totalOf(part) < 0)
  if (negative !== undefined) {
    const name = negative.name === "" ? "A part" : negative.name
    putMessage(area, `${name} is negative, so it has no share of the total. Use a bar chart.`)
    return true
  }
  const parts = foldSeries(all, theme.series.length)
  const sizes = parts.map((part) => totalOf(part))
  if (sizes.every((size) => size === 0)) {
    putMessage(area, "The total is zero, so there are no shares to draw.")
    return true
  }
  if (columns < fewestColumns || rows < 1) {
    return false
  }

  const colors = parts.map((_, index): Color => {
    return index < theme.series.length ? seriesColor(theme, index) : theme.muted
  })
  const percents = percentages(sizes)
  const lengths = apportion(sizes, columns * 8)
  const bar = colors.map((color, index): Part => ({ color, eighths: lengths[index] ?? 0 }))

  // The list has one line for each part: a square, the name, the percentage and the number.
  const values = sizes.map((size) => formatShort(size))
  const widest = (texts: readonly string[]) =>
    texts.reduce((most, text) => Math.max(most, widthOf(text)), 0)
  const names = parts.map((part) => onOneLine(part.name))
  const numbers = 2 + widest(percents) + 2 + widest(values)
  const nameRoom = Math.min(widest(names), columns - 2 - numbers)
  const listed = rows >= parts.length + 2 && nameRoom >= Math.min(8, widest(names))

  const height = listed ? Math.min(tallestBar, rows - parts.length - 1) : 1
  for (let row = 0; row < height; row++) {
    drawRow(area, row, bar)
  }
  if (!listed) {
    const entries = parts.map((_, index): LegendEntry => {
      const name = truncate(names[index] ?? "", Math.min(16, columns - 9))
      const text = `${name} ${percents[index] ?? ""}`.trim()
      return { color: colors[index] ?? theme.muted, text }
    })
    drawLegend(area, 1, legendLines(entries, columns, rows - 1))
    return true
  }
  const top = height + 1
  for (const [index, name] of names.entries()) {
    put(area, 0, top + index, "■", { fg: colors[index] ?? theme.muted })
    put(area, 2, top + index, truncate(name, nameRoom))
  }
  const after = putRight(area, 2 + nameRoom + 2, top, percents, theme.text)
  putRight(area, after + 2, top, values, theme.muted)
  return true
}
