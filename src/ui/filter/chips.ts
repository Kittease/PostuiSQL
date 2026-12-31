// The line above the rows that tells how they are filtered and sorted.
import { truncate, widthOf } from "tui"
import { type Dialect, visible } from "../../core/index.ts"
import { conditionTexts, type Sort } from "../../sql/rewrite.ts"
import { type Area, put } from "../draw.ts"

/** A condition or a sort, on one line, cut when it is long. */
export type Chip = string

/** The most columns the text of a chip takes. */
const widestChip = 40

/** The fewest columns for the start of a longer text to tell something. */
const narrowestChip = 8

function sortText(sort: Sort): string {
  if (sort.kind === "raw") {
    return `by ${sort.sql}`
  }
  const nulls = sort.nulls === undefined ? "" : ` nulls ${sort.nulls}`
  return `${sort.column} ${sort.descending ? "▼" : "▲"}${nulls}`
}

/** The conditions of a statement, then its sorts, in the order of its text. */
export function chipsOf(sql: string, sorts: readonly Sort[], dialect: Dialect): readonly Chip[] {
  return [...conditionTexts(sql, dialect), ...sorts.map(sortText)].map((text) =>
    truncate(visible(text.replace(/\s+/g, " ")), widestChip),
  )
}

/** Writes the chips on the first line of the area. Those that have no room are only counted. */
export function drawChips(area: Area, chips: readonly Chip[]): void {
  const { theme, rect } = area
  let column = 0
  for (const [index, chip] of chips.entries()) {
    const after = chips.length - index - 1
    const count = after === 0 ? 0 : widthOf(` +${after} more`)
    // A space on each side of the text.
    const room = rect.columns - column - count - 2
    if (room < Math.min(widthOf(chip), narrowestChip)) {
      put(area, column, 0, `+${after + 1} more`, { fg: theme.muted })
      return
    }
    column = put(area, column, 0, ` ${truncate(chip, room)} `, { bg: theme.selection }) + 1
  }
}
