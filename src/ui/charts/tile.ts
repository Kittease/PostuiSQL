// A tile with a single number, its name, and how it compares with another one.
import { type Color, truncate, widthOf } from "tui"
import { type Area, put } from "../draw.ts"
import type { Theme } from "../theme.ts"
import type { ChartData } from "./data.ts"
import { digitRows, drawDigits, largeDigits } from "./digits.ts"
import { onOneLine } from "./labels.ts"
import type { Comparison, Direction } from "./tile-data.ts"

const marks: Readonly<Record<Direction, string>> = { up: "▲", down: "▼", same: "=" }
/** From this height, empty rows set the number apart. */
const spaciousRows = 7

function colorOf(theme: Theme, direction: Direction): Color {
  switch (direction) {
    case "up":
      return theme.success
    case "down":
      return theme.error
    case "same":
      return theme.muted
  }
}

/** The ways to write a comparison, from the longest. The sign is in all of them. */
function wordings(comparison: Comparison): readonly string[] {
  const { delta, percent, direction } = comparison
  const name = onOneLine(comparison.name)
  if (delta === null) {
    return [`no ${name} to compare with`, `no ${name}`]
  }
  const change = `${marks[direction]} ${delta}`
  const full = percent === null ? change : `${change} (${percent})`
  return [`${full} vs ${name}`, full, change, delta]
}

function putMiddle(area: Area, row: number, text: string, color: Color, bold: boolean): void {
  const column = Math.floor((area.rect.columns - widthOf(text)) / 2)
  put(area, column, row, text, { fg: color, bold })
}

/**
 * Draws the number of a tile, in large digits when there is room. As the area gets smaller, it
 * writes a shorter comparison, then leaves out the name of the number and the comparison. The
 * number itself is never cut: returns false, and draws nothing, when it does not fit.
 */
export function drawTile(area: Area, data: ChartData): boolean {
  const { theme, rect } = area
  const { columns, rows } = rect
  const { tile } = data
  if (tile === null || rows < 1 || widthOf(tile.text) > columns) {
    return false
  }
  const { comparison, text } = tile
  const fitting = (room: number) =>
    comparison === null ? undefined : wordings(comparison).find((one) => widthOf(one) <= room)
  const color = colorOf(theme, comparison?.direction ?? "same")

  if (rows === 1) {
    const beside = fitting(columns - widthOf(text) - 2)
    const width = widthOf(text) + (beside === undefined ? 0 : 2 + widthOf(beside))
    const after = put(area, Math.floor((columns - width) / 2), 0, text, {
      fg: theme.text,
      bold: true,
    })
    put(area, after + 2, 0, beside ?? "", { fg: color })
    return true
  }

  const below = fitting(columns)
  // With two rows, what the number did says more than its name.
  const named = rows > 2 || below === undefined
  const around = (named ? 1 : 0) + (below === undefined ? 0 : 1)
  const large = rows >= digitRows + around ? largeDigits(text) : null
  const digits = large !== null && widthOf(large[0] ?? "") <= columns ? large : null
  const gap = digits !== null && rows >= spaciousRows ? 1 : 0
  const height = around + gap * around + (digits === null ? 1 : digitRows)

  let row = Math.floor((rows - height) / 2)
  if (named) {
    putMiddle(area, row, truncate(onOneLine(tile.label), columns), theme.muted, false)
    row += 1 + gap
  }
  if (digits === null) {
    putMiddle(area, row, text, theme.text, true)
    row += 1 + gap
  } else {
    drawDigits(area, row, digits, theme.text)
    row += digitRows + gap
  }
  putMiddle(area, row, below ?? "", color, false)
  return true
}
