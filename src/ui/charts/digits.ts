// Numbers written three rows high, for tiles with room.
import { type Color, widthOf } from "tui"
import { type Area, put } from "../draw.ts"

/** How many rows large digits take. */
export const digitRows = 3

/** The three rows of each character. All rows of a character have the same width. */
const glyphs: ReadonlyMap<string, readonly string[]> = new Map([
  ["0", ["█▀█", "█ █", "▀▀▀"]],
  ["1", ["▄█ ", " █ ", "▀▀▀"]],
  ["2", ["▀▀█", "█▀▀", "▀▀▀"]],
  ["3", ["▀▀█", "▀▀█", "▀▀▀"]],
  ["4", ["█ █", "▀▀█", "  ▀"]],
  ["5", ["█▀▀", "▀▀█", "▀▀▀"]],
  ["6", ["█▀▀", "█▀█", "▀▀▀"]],
  ["7", ["▀▀█", "  █", "  ▀"]],
  ["8", ["█▀█", "█▀█", "▀▀▀"]],
  ["9", ["█▀█", "▀▀█", "▀▀▀"]],
  ["-", ["  ", "▀▀", "  "]],
  [".", [" ", " ", "▀"]],
  [",", [" ", " ", "█"]],
])

/**
 * Writes a number in large digits, a row of text for each row of the screen. Null when it has a
 * character without a large form, such as the exponent of `1e+21`.
 */
export function largeDigits(text: string): readonly string[] | null {
  const lines = Array.from({ length: digitRows }, () => "")
  for (const character of text) {
    const glyph = glyphs.get(character)
    if (glyph === undefined) {
      return null
    }
    for (const [row, part] of glyph.entries()) {
      const line = lines[row] ?? ""
      lines[row] = line === "" ? part : `${line} ${part}`
    }
  }
  return lines
}

/** Draws large digits from a row of the area, in the middle. */
export function drawDigits(area: Area, row: number, lines: readonly string[], color: Color): void {
  for (const [index, line] of lines.entries()) {
    const column = Math.floor((area.rect.columns - widthOf(line)) / 2)
    put(area, column, row + index, line, { fg: color })
  }
}
