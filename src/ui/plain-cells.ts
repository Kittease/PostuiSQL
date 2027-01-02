// Changes a frame that is drawn for a terminal that cannot show it as it is: the ASCII glyphs, and
// what replaces the colours when there are none. It works on the cells, so that no panel has to know.
import type { Cells, Frame } from "tui"
import type { Theme } from "./theme.ts"

/** What stands for each glyph of the interface: the glyphs, then the ASCII character. */
const replacements: readonly (readonly [string, string])[] = [
  ["…", "~"],
  ["·", "-"],
  ["•●✱", "*"],
  ["○", "o"],
  ["◐", "@"],
  ["◼×✗", "x"],
  ["◻", "."],
  ["✓▾▼↓", "v"],
  ["▸▶→›", ">"],
  ["◀←‹", "<"],
  ["▲▴↑", "^"],
  ["■", "#"],
  // A snippet and a report.
  ["◇", "s"],
  ["▦", "r"],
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

/** The part of a filled cell of a chart, whose background is another part. */
function isBlock(point: number): boolean {
  return point >= 0x2580 && point <= 0x259f
}

// The attributes of a style, as tui keeps them.
const bold = 1
const dim = 2
const italic = 4
const underline = 8
const inverse = 16
const strikethrough = 32

/**
 * Shows without colours what only a background tells: the cursor, a match and a badge are drawn in
 * reverse, and what is selected is underlined.
 */
export function drawColorless({ cells, styles }: Frame, theme: Theme): void {
  const numberOf = (bg: Theme["cursor"]) => styles.backgrounds[styles.style({ bg })] ?? -1
  const strong = [
    theme.cursor,
    theme.focus,
    theme.match,
    theme.success,
    theme.warning,
    theme.error,
  ].map(numberOf)
  const weak = [theme.selection, theme.muted].map(numberOf)
  const changed = new Map<number, number>()

  function withoutColor(id: number): number {
    const background = styles.backgrounds[id] ?? -1
    const reversed = strong.includes(background)
    const attributes = styles.attributes[id] ?? 0
    if (background < 0 || !(reversed || weak.includes(background))) {
      return id
    }
    return styles.style({
      bold: (attributes & bold) !== 0,
      dim: (attributes & dim) !== 0,
      italic: (attributes & italic) !== 0,
      underline: !reversed || (attributes & underline) !== 0,
      inverse: reversed || (attributes & inverse) !== 0,
      strikethrough: (attributes & strikethrough) !== 0,
      link: styles.links[id] ?? "",
    })
  }

  for (let at = 0; at < cells.styles.length; at++) {
    const id = cells.styles[at] ?? 0
    if (id === 0 || isBlock(cells.chars[at] ?? space)) {
      continue
    }
    let plain = changed.get(id)
    if (plain === undefined) {
      plain = withoutColor(id)
      changed.set(id, plain)
    }
    cells.styles[at] = plain
  }
}
