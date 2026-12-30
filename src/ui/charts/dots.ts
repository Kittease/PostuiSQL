// Draws lines and light fills with braille dots, 2 by 4 in each cell. A cell has one colour.
import { type Canvas, createCanvas } from "tui"
import { type Area, put } from "../draw.ts"
import { seriesColor } from "./legend.ts"
import type { Plot } from "./plot.ts"

/** The height of a cell in dots. */
export const dotsPerRow = 4

/** The bit of each dot in a braille character, by row then column. */
const bits = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80]
const firstBraille = 0x2800

// The canvas keeps a number for each dot. Here it is not a colour, since those of a theme can be
// numbers of the terminal: it is twice the position of the series, plus one for a fill.

/** The number of a dot on the line of a series. */
export function lineDot(series: number): number {
  return series * 2
}

/** The number of a dot between the line of a series and zero. */
export function fillDot(series: number): number {
  return series * 2 + 1
}

/** An empty canvas that covers the marks of a plot, over the whole height of its area. */
export function createDots(area: Area, plot: Plot): Canvas {
  const canvas = createCanvas("braille")
  canvas.resize(plot.slot, area.rect.rows)
  return canvas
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
function mainSeries(dots: readonly number[]): number {
  let best = 0
  let most = 0
  for (const dot of dots) {
    const series = dot >> 1
    let weight = 0
    for (const other of dots) {
      if (other >= 0 && other >> 1 === series) {
        weight += (other & 1) === 0 ? bits.length : 1
      }
    }
    if (dot >= 0 && weight > most) {
      best = series
      most = weight
    }
  }
  return best
}

/** Puts the dots on the screen. Cells without a dot keep what is under them. */
export function drawDots(area: Area, plot: Plot, canvas: Canvas): void {
  for (let row = 0; row < area.rect.rows; row++) {
    // Neighbours of one colour are written together.
    let text = ""
    let color = seriesColor(area.theme, 0)
    let start = 0
    for (let column = 0; column < plot.slot; column++) {
      const dots = bits.map((_, at) =>
        canvas.get(column * 2 + (at & 1), row * dotsPerRow + (at >> 1)),
      )
      const shape = dots.reduce((sum, dot, at) => sum + (dot < 0 ? 0 : (bits[at] ?? 0)), 0)
      const next = shape === 0 ? color : seriesColor(area.theme, mainSeries(dots))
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
