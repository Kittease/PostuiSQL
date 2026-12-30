// Vertical bars: side by side for each series, or stacked.
import type { Area } from "../draw.ts"
import { drawColumn, type Part } from "./blocks.ts"
import { type ChartData, foldSeries, type Series } from "./data.ts"
import { type LegendEntry, seriesColor } from "./legend.ts"
import { drawPlot } from "./plot.ts"
import { type Extent, eighthsOf, extentOf } from "./scale.ts"

/** Bars do not get wider than this, in columns. */
const widestBar = 6

/**
 * Draws one bar for each number, those of a category side by side. Returns false, and draws
 * nothing, when the area is too small.
 */
export function drawBars(area: Area, data: ChartData): boolean {
  const { series, categories } = data
  const count = series.length
  const legend = series.map(
    (one, index): LegendEntry => ({ color: seriesColor(area.theme, index), text: one.name }),
  )
  const plot = drawPlot(area, {
    categories,
    legend,
    extentOf: (shown) => extentOf(series.flatMap((one) => one.values.slice(0, shown))),
    // Groups need a space between them. Single bars can touch.
    minimumSlot: count === 1 ? 1 : count + 1,
    placeAcross: null,
  })
  if (plot === null) {
    return false
  }
  const { scale, zeroRow, left, slot, shown } = plot
  const width = Math.max(1, Math.min(widestBar, Math.floor((slot - 1) / count)))
  const margin = Math.floor((slot - width * count) / 2)
  for (const [index, one] of series.entries()) {
    const color = seriesColor(area.theme, index)
    for (const [at, value] of one.values.slice(0, shown).entries()) {
      if (value !== null) {
        const column = left + at * slot + margin + index * width
        const parts: Part[] = [{ color, eighths: eighthsOf(value, scale.perRow) }]
        drawColumn(area, column, width, zeroRow, value < 0 ? "down" : "up", parts)
      }
    }
  }
  return true
}

/** The numbers of a category on one side of zero, in the order of the series. */
function sideOf(series: readonly Series[], category: number, sign: 1 | -1): number[] {
  return series.map((one) => Math.max(0, (one.values[category] ?? 0) * sign))
}

function sumOf(numbers: readonly number[]): number {
  return numbers.reduce((total, number) => total + number, 0)
}

/** The extent of the first bars, whose length is the sum of their numbers. */
function stackedExtent(series: readonly Series[], shown: number): Extent {
  const { whole } = extentOf(series.flatMap((one) => one.values.slice(0, shown)))
  let high = 0
  let low = 0
  for (let index = 0; index < shown; index++) {
    high = Math.max(high, sumOf(sideOf(series, index, 1)))
    low = Math.min(low, -sumOf(sideOf(series, index, -1)))
  }
  return { high, low, whole }
}

/** Cuts a bar where each number ends. Its whole length is that of the total. */
function partsOf(area: Area, numbers: readonly number[], perRow: number): Part[] {
  const total = eighthsOf(sumOf(numbers), perRow)
  const parts: Part[] = []
  let sum = 0
  let from = 0
  for (const [index, number] of numbers.entries()) {
    sum += number
    const to = Math.min(total, Math.round((sum / perRow) * 8))
    const { muted, series } = area.theme
    // Beyond the colours of the theme, there is only the series that adds up the others.
    const color = index < series.length ? seriesColor(area.theme, index) : muted
    parts.push({ color, eighths: to - from })
    from = to
  }
  // A total too small for an eighth is still drawn, in the colour of its largest number.
  const largest = numbers.indexOf(Math.max(...numbers))
  return parts.map(({ color, eighths }, index) => ({
    color,
    eighths: index === largest ? eighths + total - from : eighths,
  }))
}

/**
 * Draws one bar for each category, with the numbers of its series on top of each other. Negative
 * numbers are stacked below zero. When there are more series than colours, the smallest ones are
 * added up. Returns false, and draws nothing, when the area is too small.
 */
export function drawStackedBars(area: Area, data: ChartData): boolean {
  const { categories } = data
  const { theme } = area
  const colors = theme.series.length
  const series = foldSeries(data.series, colors)
  const legend = series.map((one, index): LegendEntry => {
    return { color: index < colors ? seriesColor(theme, index) : theme.muted, text: one.name }
  })
  const plot = drawPlot(area, {
    categories,
    legend,
    extentOf: (shown) => stackedExtent(series, shown),
    minimumSlot: 1,
    placeAcross: null,
  })
  if (plot === null) {
    return false
  }
  const { scale, zeroRow, left, slot, shown } = plot
  const width = Math.max(1, Math.min(widestBar, slot - 1))
  const margin = Math.floor((slot - width) / 2)
  for (let index = 0; index < shown; index++) {
    const column = left + index * slot + margin
    const up = partsOf(area, sideOf(series, index, 1), scale.perRow)
    const down = partsOf(area, sideOf(series, index, -1), scale.perRow)
    drawColumn(area, column, width, zeroRow, "up", up)
    drawColumn(area, column, width, zeroRow, "down", down)
  }
  return true
}
