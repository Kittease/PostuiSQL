// How a value becomes the text of a cell.
import type { Color } from "tui"
import type { Value } from "../../core/index.ts"
import type { Theme } from "../theme.ts"
import type { GridColumn } from "./columns.ts"

/** A cell ready to be drawn. The grid cuts the text to the column and adds the background. */
export interface CellLook {
  /** On one line, without control characters. */
  readonly text: string
  readonly color: Color
  readonly italic: boolean
}

/** Draws a value of a column. It is called for each visible cell, at each frame. */
export type CellRenderer = (value: Value, column: GridColumn, theme: Theme) => CellLook

/** More characters than the widest column shows, so that a long value costs as much as a short. */
const readCharacters = 200

/** Draws every value as the text the server sent. */
export const plainCell: CellRenderer = (value, _column, theme) => {
  if (value === null) {
    return { text: "NULL", color: theme.muted, italic: true }
  }
  const text = value.slice(0, readCharacters).replace(/\p{Cc}/gu, " ")
  return { text, color: theme.text, italic: false }
}
