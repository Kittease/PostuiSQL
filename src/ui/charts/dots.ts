// Draws lines and light fills with braille dots, 2 by 4 in each cell. A cell has one colour.
import { type Area, put } from "../draw.ts"
import { seriesColor } from "./legend.ts"
import type { Plot } from "./plot.ts"

/** The height of a cell in dots. */
export const dotsPerRow = 4

/** The bit of each dot in a braille character, by row then column. */
const bits = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80]
const firstBraille = 0x2800

// There is a number for each dot. It is not a colour, since those of a theme can be
// numbers of the terminal: it is twice the position of the series, plus one for a fill.

/** The number of a dot on the line of a series. */
export function lineDot(series: number): number {
  return series * 2
}

/** The number of a dot between the line of a series and zero. */
export function fillDot(series: number): number {
  return series * 2 + 1
}

/** What an empty dot holds. */
const empty = -1

/**
 * The dots of a plot, counted from its top left. The canvas of `tui` does the same and more, but
 * takes longer than a frame for the lines of thousands of points.
 */
export class Dots {
  readonly width: number
  readonly height: number
  readonly #dots: Int32Array

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.#dots = new Int32Array(width * height).fill(empty)
  }

  /** The number of a dot, or -1 when it is empty. */
  get(x: number, y: number): number {
    return this.#dots[y * this.width + x] ?? empty
  }

  /** Sets a dot. One that is outside is left out. */
  set(x: number, y: number, dot: number): void {
    if (x >= 0 && y >= 0 && x < this.width && y < this.height) {
      this.#dots[y * this.width + x] = dot
    }
  }

  /** Sets the dots between two others, both included, from the left to the right. */
  line(left: number, from: number, right: number, to: number, dot: number): void {
    const across = right - left
    const down = -Math.abs(to - from)
    const step = from < to ? 1 : -1
    let x = left
    let y = from
    let error = across + down
    for (let count = across - down; count >= 0; count--) {
      this.set(x, y, dot)
      if (x === right && y === to) {
        return
      }
      const twice = error * 2
      if (twice >= down) {
        error += down
        x++
      }
      if (twice <= across) {
        error += across
        y += step
      }
    }
  }
}

/** The empty dots that cover the marks of a plot, over the whole height of its area. */
export function createDots(area: Area, plot: Plot): Dots {
  return new Dots(plot.slot * 2, Math.max(0, area.rect.rows) * dotsPerRow)
}

/**
 * The row of dots of a value, from the top of the area. Zero is in the middle of its line. The
 * first dot of other values is beside that line, and a value on a tick is at the far edge of the
 * row of its label, where a bar would end.
 */
export function dotRow(plot: Plot, value: number, rows: number): number {
  const dots = Math.round((value / plot.scale.perRow) * dotsPerRow)
  const line = plot.zeroRow * dotsPerRow
  const row = dots > 0 ? line - dots : dots < 0 ? line + dotsPerRow - 1 - dots : line + 1
  // A small area has no line at zero: zero is then at its lower edge.
  return Math.min(row, rows * dotsPerRow - 1)
}

/** The series with the most dots in a cell. A line counts more than any fill. */
function mainSeries(cell: Int32Array): number {
  let best = 0
  let most = 0
  let last = empty
  for (const dot of cell) {
    const series = dot >> 1
    // Neighbours are often of the same series, which needs to be counted only once.
    if (dot < 0 || series === last) {
      continue
    }
    last = series
    let weight = 0
    for (const other of cell) {
      if (other >= 0 && other >> 1 === series) {
        weight += (other & 1) === 0 ? bits.length : 1
      }
    }
    if (weight > most) {
      best = series
      most = weight
    }
  }
  return best
}

/** Puts the dots on the screen. Cells without a dot keep what is under them. */
export function drawDots(area: Area, plot: Plot, dots: Dots): void {
  const cell = new Int32Array(bits.length)
  for (let row = 0; row < area.rect.rows; row++) {
    // Neighbours of one colour are written together.
    let text = ""
    let color = seriesColor(area.theme, 0)
    let start = 0
    for (let column = 0; column < plot.slot; column++) {
      let shape = 0
      for (const [at, bit] of bits.entries()) {
        const dot = dots.get(column * 2 + (at & 1), row * dotsPerRow + (at >> 1))
        cell[at] = dot
        shape += dot < 0 ? 0 : bit
      }
      const next = shape === 0 ? color : seriesColor(area.theme, mainSeries(cell))
      if (shape === 0 || next !== color) {
        put(area, plot.left + start, row, text, { fg: color })
        text = ""
      }
      if (shape !== 0) {
        start = text === "" ? column : start
        text += String.fromCharCode(firstBraille + shape)
        color = next
      }
    }
    put(area, plot.left + start, row, text, { fg: color })
  }
}
