// The logo in the interface: an elephant whose eyes are a prompt and a cursor, in half blocks. It is
// drawn for this size: assets/logo/logo-pixel.svg has more pixels.
import { type Area, put } from "./draw.ts"
import { type LogoColors, logoColors } from "./theme.ts"

/** The pixels: an ear `e`, the head `h`, an eye `o`. */
export const logoPixels: readonly string[] = [
  ".ee.hhhh.ee.",
  "eeehhhhhheee",
  "eehohhhhhhee",
  "eehhohhhhhee",
  "eehohhooohee",
  ".eehhhhhhee.",
  "..e.hhhh.e..",
  "....hhhh....",
  "....hhh.hh..",
  ".....hhhh...",
]

const columns = 12
/** The rows of the screen that the logo takes: a row has two pixels. */
const rows = logoPixels.length / 2

type Part = "none" | "ears" | "head" | "eyes"

/** What is at a place of the drawing. */
function partAt(row: number, column: number): Part {
  switch (logoPixels[row]?.charAt(column)) {
    case "e":
      return "ears"
    case "h":
      return "head"
    case "o":
      return "eyes"
    default:
      return "none"
  }
}

/** Draws two pixels in one cell. An eye is always behind the block: without colours, it is a hole. */
function putPixels(
  area: Area,
  colors: LogoColors,
  column: number,
  row: number,
  upper: Part,
  lower: Part,
): void {
  if (upper === lower) {
    if (upper !== "none") {
      put(area, column, row, "█", { fg: colors[upper] })
    }
    return
  }
  const lowerInFront = upper === "none" || upper === "eyes"
  const [front, back] = lowerInFront ? [lower, upper] : [upper, lower]
  if (front !== "none") {
    const bg = back === "none" ? area.theme.background : colors[back]
    put(area, column, row, lowerInFront ? "▄" : "▀", { fg: colors[front], bg })
  }
}

/** Draws the logo in the middle of an empty area. Returns false, and draws nothing, without room. */
export function drawLogo(area: Area): boolean {
  const { theme, rect } = area
  if (rect.rows < rows || rect.columns < columns) {
    return false
  }
  const colors = logoColors(theme)
  const left = (rect.columns - columns) >> 1
  const top = (rect.rows - rows) >> 1
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const upper = partAt(row * 2, column)
      const lower = partAt(row * 2 + 1, column)
      putPixels(area, colors, left + column, top + row, upper, lower)
    }
  }
  return true
}
