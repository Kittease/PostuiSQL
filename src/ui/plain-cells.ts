// Changes a frame that is drawn for a terminal that does not have the glyphs of the interface. It works
// on the cells, so that no panel has to know.
import type { Cells } from "tui"

/** What stands for each glyph of the interface: the glyphs, then the ASCII character. */
const replacements: readonly (readonly [string, string])[] = [
  ["…", "~"],
  ["·", "-"],
  ["•●✱", "*"],
  ["○", "o"],
  ["◼×✗", "x"],
  ["◻", "."],
  ["✓▾▼↓", "v"],
  ["▸▶→›", ">"],
  ["◀←‹", "<"],
  ["▲▴↑", "^"],
  ["■", "#"],
  // Bars and columns: what is nearly full, half full and nearly empty.
  ["█▇▆▉▊▋▓▐", "#"],
  ["▅▄▌▍▒", "="],
  ["▃▂▁", "_"],
  ["▎▏", "-"],
  ["░", "."],
  // The upper half of a block is a part of the large digits.
  ["▀", '"'],
  ["─━┄┅┈┉╌╍═╴╶╸╺", "-"],
  ["│┃┆┇┊┋╎╏║╵╷╹╻", "|"],
]

const ascii: ReadonlyMap<number, number> = new Map(
  replacements.flatMap(([glyphs, replacement]) =>
    [...glyphs].map((glyph): [number, number] => [
      glyph.codePointAt(0) ?? 0,
      replacement.charCodeAt(0),
    ]),
  ),
)

const code = (character: string) => character.charCodeAt(0)
const space = code(" ")

/** The dots of a braille character in its two upper rows, and in its two lower ones. */
const upperDots = 0x1b
const lowerDots = 0xe4

/** The ASCII character for a glyph of the interface. Any other character stays as it is. */
export function asciiOf(point: number): number {
  if (point < 0x80) {
    return point
  }
  if (point >= 0x2800 && point <= 0x28ff) {
    const upper = (point & upperDots) !== 0
    const lower = (point & lowerDots) !== 0
    return upper && lower ? code(":") : upper ? code("'") : lower ? code(".") : space
  }
  // What is neither a horizontal nor a vertical line is a corner or a crossing.
  return ascii.get(point) ?? (point >= 0x2500 && point <= 0x257f ? code("+") : point)
}

/**
 * Replaces the glyphs of the interface by ASCII characters. The same characters in the user's data
 * are replaced too: the terminal could not draw them either.
 */
export function drawAscii({ chars }: Cells): void {
  for (let at = 0; at < chars.length; at++) {
    const point = chars[at] ?? space
    if (point >= 0x80) {
      chars[at] = asciiOf(point)
    }
  }
}
