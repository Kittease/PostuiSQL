// What charts with a vertical axis share: the legend, the axis with its ticks, the zero line and
// the names of the categories. A chart then draws its own marks in what is left.
import { widthOf } from "tui"
import { type Area, put } from "../draw.ts"
import { type PlacedLabel, placeLabels } from "./labels.ts"
import { drawLegend, type LegendEntry, legendLines } from "./legend.ts"
import { formatNumber, tickFormat } from "./numbers.ts"
import { type Extent, fitScale, type Scale, ticksOf } from "./scale.ts"

/** What the drawing around a chart depends on. */
export interface PlotInput {
  readonly categories: readonly string[]
  /** One entry for each series. A single one is not shown. */
  readonly legend: readonly LegendEntry[]
  /** The extent of the numbers of the first categories. */
  readonly extentOf: (shown: number) => Extent
  /** The fewest columns a category can be drawn in. */
  readonly minimumSlot: number
  /**
   * Null when each category has columns of its own. Otherwise the marks of all the categories
   * share the whole width, which is then the only slot, and this places their labels in it.
   */
  readonly placeAcross: ((columns: number) => readonly PlacedLabel[]) | null
}

/** Where the marks of a chart go, in rows and columns of its area. */
export interface Plot {
  readonly scale: Scale
  /** The row at zero. Values above it start on the row before, and those below on the row after. */
  readonly zeroRow: number
  /** The column of the first category. */
  readonly left: number
  /** The columns of each category, or of all of them when they share the width. */
  readonly slot: number
  /** How many slots are drawn, from the first. */
  readonly shown: number
}

/** A plot, and what is around it. */
interface Placement {
  readonly plot: Plot
  /** Whether there is a line at zero. */
  readonly zeroLine: boolean
  /** The numbers of the axis, from the lowest, or null without an axis. */
  readonly ticks: readonly string[] | null
  /** The columns of the axis, its line included. */
  readonly axisColumns: number
}

/** From this height there is a zero line, the names of the categories and an axis. */
const rowsWithAxis = 4
/** The fewest columns left for the marks beside an axis. */
const columnsWithAxis = 12
/** Categories do not spread further than this, unless a chart needs it. */
const widestSlot = 20

/** Finds the place of the marks below `top` rows. Null when they do not fit. */
function place(rect: Area["rect"], input: PlotInput, top: number, axis: boolean): Placement | null {
  const { categories, minimumSlot, placeAcross } = input
  const count = placeAcross === null ? categories.length : 1
  const widest = placeAcross === null ? Math.max(widestSlot, minimumSlot + 4) : rect.columns
  const framed = rect.rows >= rowsWithAxis
  const labelRows = framed && categories.some((name) => name.trim() !== "") ? 1 : 0
  // The width of the axis depends on the numbers shown, and how many are shown on that width.
  // Every turn shows fewer of them, or is the last one.
  let shown = Math.min(count, Math.floor(rect.columns / minimumSlot))
  while (shown > 0) {
    const extent = input.extentOf(shown)
    const zeroLine = framed || extent.low < 0
    const scale = fitScale(extent, rect.rows - top - labelRows - (zeroLine ? 1 : 0))
    if (scale === null) {
      return null
    }
    const format = tickFormat(scale.step, scale.perRow * Math.max(scale.above, scale.below))
    const ticks = axis ? ticksOf(scale).map((tick) => format(tick.value)) : null
    // A space and the line follow the numbers.
    const axisColumns =
      ticks === null ? 0 : 2 + ticks.reduce((most, text) => Math.max(most, widthOf(text)), 0)
    const columns = rect.columns - axisColumns
    const wanted = count * minimumSlot
    // Rather no axis than fewer categories, when that is enough to show them all.
    if (axis && (columns < columnsWithAxis || (wanted > columns && wanted <= rect.columns))) {
      return null
    }
    const fitting = Math.floor(columns / minimumSlot)
    if (fitting < shown) {
      shown = fitting
      continue
    }
    const slot = Math.min(Math.floor(columns / shown), widest)
    const left = axisColumns + Math.floor((columns - slot * shown) / 2)
    const plot: Plot = { scale, zeroRow: top + scale.above, left, slot, shown }
    return { plot, zeroLine, ticks, axisColumns }
  }
  return null
}

function drawAxis(area: Area, placement: Placement): void {
  const { theme } = area
  const { plot, ticks, axisColumns } = placement
  const { scale, zeroRow } = plot
  if (ticks === null) {
    return
  }
  const line = axisColumns - 1
  for (let row = zeroRow - scale.above; row <= zeroRow + scale.below; row++) {
    put(area, line, row, "│", { fg: theme.border })
  }
  for (const [index, tick] of ticksOf(scale).entries()) {
    const text = ticks[index] ?? ""
    const row = zeroRow - tick.row
    put(area, line - 1 - widthOf(text), row, text, { fg: theme.muted })
    const mark = tick.row !== 0 ? "┤" : scale.below === 0 ? "└" : scale.above === 0 ? "┌" : "┼"
    put(area, line, row, mark, { fg: theme.border })
  }
}

/**
 * Draws what goes around the marks and says where to put them. As the area gets smaller, it writes
 * fewer names of categories, then leaves out the legend and the axis. When there are more
 * categories than columns, it writes how many are drawn. Returns null, and draws nothing, when
 * even the marks do not fit.
 */
export function drawPlot(area: Area, input: PlotInput): Plot | null {
  const { theme, rect } = area
  const { categories, legend, placeAcross } = input
  const count = placeAcross === null ? categories.length : 1
  const { columns, rows } = rect
  const framed = rows >= rowsWithAxis
  const lines =
    legend.length > 1 && rows > rowsWithAxis
      ? legendLines(legend, columns, Math.max(1, rows >> 3))
      : []
  const find = (top: number) =>
    (framed ? place(rect, input, top, true) : null) ?? place(rect, input, top, false)

  let placement = find(lines.length)
  let note = ""
  if (placement !== null && placement.plot.shown < count) {
    // One more row, to say that some categories are missing.
    placement = find(lines.length + 1)
    const shown = formatNumber(placement?.plot.shown ?? 0, 0)
    note = `${shown} of ${formatNumber(count, 0)} shown`
  }
  if (placement === null || widthOf(note) > columns) {
    return null
  }

  const { plot, zeroLine, axisColumns } = placement
  put(area, 0, 0, note, { fg: theme.muted })
  drawLegend(area, note === "" ? 0 : 1, lines)
  if (zeroLine) {
    put(area, axisColumns, plot.zeroRow, "─".repeat(columns - axisColumns), { fg: theme.border })
  }
  drawAxis(area, placement)
  if (framed) {
    const labelRow = plot.zeroRow + plot.scale.below + 1
    const labels =
      placeAcross === null
        ? placeLabels(categories.slice(0, plot.shown), plot.slot)
        : placeAcross(plot.slot)
    for (const label of labels) {
      put(area, plot.left + label.column, labelRow, label.text, { fg: theme.muted })
    }
  }
  return plot
}
