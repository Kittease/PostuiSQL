// Lines through the numbers of each series, with or without a fill down to zero.
import type { Area } from "../draw.ts"
import type { ChartData, Series } from "./data.ts"
import { placeTimes } from "./dates.ts"
import { createDots, type Dots, dotRow, dotsPerRow, drawDots, fillDot, lineDot } from "./dots.ts"
import { type PlacedLabel, placePoints } from "./labels.ts"
import { type LegendEntry, seriesColor } from "./legend.ts"
import { drawPlot, type Plot } from "./plot.ts"
import { extentOf } from "./scale.ts"

/** The fewest columns in which a line still has a shape. */
const fewestColumns = 4

/** Where categories are, from 0 at the left edge to 1 at the right edge. */
interface Axis {
  /** The categories from left to right. */
  readonly order: readonly number[]
  /** One for each category, in the order of the data. */
  readonly positions: readonly number[]
  /** Places the labels in some columns. */
  readonly place: (columns: number) => readonly PlacedLabel[]
}

/** The column of dots of a position. The first and the last ones are at the edges. */
function dotColumn(position: number, columns: number): number {
  return Math.round(position * (columns * 2 - 1))
}

/** Dates are as far apart as in time, whatever the order of the rows. */
function timeAxis(times: readonly number[]): Axis {
  const order = times.map((_, index) => index)
  order.sort((a, b) => (times[a] ?? 0) - (times[b] ?? 0) || a - b)
  const first = times[order[0] ?? 0] ?? 0
  const range = (times[order.at(-1) ?? 0] ?? 0) - first
  const positionOf = (time: number) => (range === 0 ? 0.5 : (time - first) / range)
  return {
    order,
    positions: times.map(positionOf),
    place: (columns) =>
      placeTimes(times, columns, (time) => dotColumn(positionOf(time), columns) >> 1),
  }
}

/** Other categories are at the same distance from each other, in the order of the rows. */
function categoryAxis(categories: readonly string[]): Axis {
  const last = categories.length - 1
  const positionOf = (index: number) => (last === 0 ? 0.5 : index / last)
  return {
    order: categories.map((_, index) => index),
    positions: categories.map((_, index) => positionOf(index)),
    place: (columns) =>
      placePoints(categories, columns, (index) => dotColumn(positionOf(index), columns) >> 1),
  }
}

/** A point, in dots from the top left of the dots. */
interface Dot {
  readonly x: number
  readonly y: number
}

/** The points of a series that follow each other. A gap starts another run. */
function runsOf(series: Series, axis: Axis, plot: Plot, rows: number): readonly (readonly Dot[])[] {
  const runs: Dot[][] = []
  let run: Dot[] = []
  for (const index of axis.order) {
    const value = series.values[index] ?? null
    if (value === null) {
      run = []
      continue
    }
    if (run.length === 0) {
      runs.push(run)
    }
    const x = dotColumn(axis.positions[index] ?? 0, plot.slot)
    run.push({ x, y: dotRow(plot, value, rows) })
  }
  return runs
}

/** The two columns of dots of the cell of a lone point, which is drawn as wide as its cell. */
function cellOf(x: number): readonly [number, number] {
  const left = x - (x % 2)
  return [left, left + 1]
}

function drawRun(dots: Dots, run: readonly Dot[], color: number): void {
  const [first] = run
  if (first === undefined) {
    return
  }
  if (run.length === 1) {
    const [left, right] = cellOf(first.x)
    dots.line(left, first.y, right, first.y, color)
  }
  // The points of a column are one vertical line, however many times the numbers go up and down.
  let last = first
  let top = first.y
  let bottom = first.y
  for (const to of run) {
    if (to.x === last.x) {
      top = Math.min(top, to.y)
      bottom = Math.max(bottom, to.y)
    } else {
      dots.line(last.x, top, last.x, bottom, color)
      dots.line(last.x, last.y, to.x, to.y, color)
      top = to.y
      bottom = to.y
    }
    last = to
  }
  dots.line(last.x, top, last.x, bottom, color)
}

/** The line at zero, in rows of dots. */
interface ZeroLine {
  readonly top: number
  readonly bottom: number
}

/** How far a row of dots is from the line at zero: positive above it, negative below. */
function heightOf(y: number, zero: ZeroLine): number {
  return y < zero.top ? zero.top - y : y > zero.bottom ? zero.bottom - y : 0
}

/** The heights of a series in each column of dots, the furthest from zero, or 0 in its gaps. */
function heightsOf(runs: readonly (readonly Dot[])[], width: number, zero: ZeroLine): number[] {
  const heights = Array.from({ length: width }, () => 0)
  const reach = (x: number, y: number) => {
    const height = heightOf(y, zero)
    if (x < width && Math.abs(height) > Math.abs(heights[x] ?? 0)) {
      heights[x] = height
    }
  }
  for (const run of runs) {
    const [first] = run
    if (first !== undefined && run.length === 1) {
      for (const x of cellOf(first.x)) {
        reach(x, first.y)
      }
    }
    for (const [index, to] of run.entries()) {
      const from = (index === 0 ? undefined : run[index - 1]) ?? to
      reach(to.x, to.y)
      for (let x = from.x; x < to.x; x++) {
        reach(x, Math.round(from.y + ((to.y - from.y) * (x - from.x)) / (to.x - from.x)))
      }
    }
  }
  return heights
}

/** Sets a dot of a fill, which has one dot in two. */
function setFill(dots: Dots, x: number, y: number, series: number): void {
  if ((x + y) % 2 === 0) {
    dots.set(x, y, fillDot(series))
  }
}

/** Fills between the lines and zero with one dot in two. The lowest series is in front. */
function drawFills(
  dots: Dots,
  series: readonly (readonly (readonly Dot[])[])[],
  zero: ZeroLine,
): void {
  const heights = series.map((runs) => heightsOf(runs, dots.width, zero))
  for (let x = 0; x < dots.width; x++) {
    const columns = heights
      .map((one, index) => ({ index, height: one[x] ?? 0 }))
      .sort((a, b) => Math.abs(a.height) - Math.abs(b.height) || a.index - b.index)
    // Each dot is set once, by the series in front: the others only show above it.
    let above = 0
    let below = 0
    for (const { index, height } of columns) {
      for (let at = above + 1; at <= height; at++) {
        setFill(dots, x, zero.top - at, index)
      }
      for (let at = below + 1; at <= -height; at++) {
        setFill(dots, x, zero.bottom + at, index)
      }
      above = Math.max(above, height)
      below = Math.max(below, -height)
    }
  }
}

function drawSeries(area: Area, data: ChartData, filled: boolean): boolean {
  const { categories, times, series } = data
  const axis = times === null ? categoryAxis(categories) : timeAxis(times)
  const plot = drawPlot(area, {
    categories,
    legend: series.map(
      (one, index): LegendEntry => ({ color: seriesColor(area.theme, index), text: one.name }),
    ),
    extentOf: () => extentOf(series.flatMap((one) => one.values)),
    minimumSlot: fewestColumns,
    placeAcross: axis.place,
  })
  if (plot === null) {
    return false
  }
  const { rows } = area.rect
  const dots = createDots(area, plot)
  const runs = series.map((one) => runsOf(one, axis, plot, rows))
  if (filled) {
    const top = plot.zeroRow * dotsPerRow
    drawFills(dots, runs, { top, bottom: top + dotsPerRow - 1 })
  }
  // The first series is drawn last, so that it stays whole where lines cross.
  for (const [index, one] of [...runs.entries()].reverse()) {
    for (const run of one) {
      drawRun(dots, run, lineDot(index))
    }
  }
  drawDots(area, plot, dots)
  return true
}

/**
 * Draws a line through the numbers of each series, broken where one is missing. A number between
 * two gaps is a short dash. All the categories are drawn, however many there are. Returns false,
 * and draws nothing, when the area is too small.
 */
export function drawLines(area: Area, data: ChartData): boolean {
  return drawSeries(area, data, false)
}

/**
 * Draws lines like `drawLines`, with a light fill between each one and zero. The series are not
 * added up: each line is at the height of its own numbers.
 */
export function drawAreas(area: Area, data: ChartData): boolean {
  return drawSeries(area, data, true)
}
