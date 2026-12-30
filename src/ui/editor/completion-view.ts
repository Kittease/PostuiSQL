// Draws the suggestions in a box next to the cursor of the editor.
import { type Color, drawBox, paint, type Rect, truncate, widthOf } from "tui"
import { visible } from "../../core/index.ts"
import type { Suggestion, SuggestionKind } from "../../sql/complete.ts"
import { type Area, put } from "../draw.ts"
import { cursorTheme, overlayTheme, type Theme } from "../theme.ts"
import type { CompletionPopup } from "./completion.state.ts"

/** The most suggestions in view. */
const maxRows = 8

/** The widest name and the widest detail. Longer ones are cut. */
const maxLabel = 40
const maxDetail = 32

/** How many suggestions are measured to choose the width, which then stays while moving. */
const measured = 200

/** The two bars at the bottom of the screen. */
const barRows = 2

/** The border and the space on both sides of a row. */
const frameColumns = 4

/** The columns of the marker with the space after it. */
const markerColumns = 2

/** The letter that tells what a suggestion is, so that it does not rely on colours. */
const markers: Readonly<Record<SuggestionKind, string>> = {
  relation: "T",
  column: "C",
  schema: "S",
  function: "F",
  keyword: "K",
}

function markerColor(theme: Theme, kind: SuggestionKind): Color {
  switch (kind) {
    case "relation":
    case "schema":
      return theme.focus
    case "column":
      return theme.syntax.string
    case "function":
      return theme.syntax.function
    case "keyword":
      return theme.syntax.keyword
  }
}

/** The name as it is drawn. One from a database can hold any character. */
function labelOf({ label }: Suggestion): string {
  return visible(label)
}

/** What is written after a name: the type of a column, what a relation is... */
function detailOf({ kind, detail }: Suggestion): string {
  return kind === "keyword" ? "keyword" : visible(detail)
}

/** Where a box goes, and how many rows it has with its border. */
export interface PopupPlace {
  readonly y: number
  readonly rows: number
}

/**
 * Puts a box below the line of the cursor, or above it when it does not fit below and there is more
 * room there. It is cut to the room there is, and never covers the line of the cursor.
 *
 * @param top the first row it can use, and `bottom` the one after the last.
 */
export function placePopup(line: number, wanted: number, top: number, bottom: number): PopupPlace {
  const below = Math.max(0, bottom - line - 1)
  const above = Math.max(0, line - top)
  if (below >= wanted || below >= above) {
    return { y: line + 1, rows: Math.min(wanted, below) }
  }
  const rows = Math.min(wanted, above)
  return { y: line - rows, rows }
}

function widest(suggestions: readonly Suggestion[], textOf: (one: Suggestion) => string): number {
  return suggestions.reduce((width, one) => Math.max(width, widthOf(textOf(one))), 0)
}

/**
 * Draws the list at the cursor of the frame, which the editor has just placed, with the names below
 * what is typed. Draws nothing when the cursor is not shown.
 */
export function drawCompletion(area: Area, popup: CompletionPopup): void {
  const { frame, rect } = area
  const { cursor } = frame
  const { suggestions, highlighted, typed } = popup
  if (cursor === null) {
    return
  }
  const wanted = Math.min(maxRows, suggestions.length) + 2
  const { y, rows } = placePopup(cursor.y, wanted, rect.y, rect.y + rect.rows - barRows)
  const count = rows - 2
  if (count < 1) {
    return
  }
  const sample = suggestions.slice(0, measured)
  const label = Math.min(maxLabel, widest(sample, labelOf))
  const detail = Math.min(maxDetail, widest(sample, detailOf))
  const gap = detail === 0 ? 0 : 2
  const columns = Math.min(rect.columns, frameColumns + markerColumns + label + gap + detail)
  // The border, a space and the marker are before the names.
  const wantedX = cursor.x - widthOf(typed) - 2 - markerColumns
  const x = Math.max(rect.x, Math.min(wantedX, rect.x + rect.columns - columns))
  const box: Rect = { x, y, columns, rows }

  const theme = overlayTheme(area.theme)
  const outside: Area = { frame, theme, rect: box }
  const surface = { bg: theme.background, fg: theme.focus }
  paint(frame, box, surface)
  drawBox(frame.cells, box, { border: "rounded", style: frame.styles.style(surface) })

  // The highlighted row stays in the middle, except near both ends.
  const first = Math.max(0, Math.min(highlighted - (count >> 1), suggestions.length - count))
  for (const [index, one] of suggestions.slice(first, first + count).entries()) {
    const current = first + index === highlighted
    const colors = current ? cursorTheme(theme) : theme
    const row: Rect = { x: x + 1, y: y + 1 + index, columns: columns - 2, rows: 1 }
    const line: Area = { frame, theme: colors, rect: row }
    paint(frame, row, { bg: colors.background })
    const marker = current ? colors.text : markerColor(colors, one.kind)
    put(line, 1, 0, markers[one.kind], { fg: marker, bold: true })
    const start = 1 + markerColumns
    put(line, start, 0, truncate(labelOf(one), label), { bold: current })
    const room = row.columns - 1 - (start + label + gap)
    if (room > 0) {
      const text = truncate(detailOf(one), Math.min(detail, room))
      put(line, start + label + gap, 0, text, { fg: colors.muted })
    }
  }
  if (suggestions.length > count) {
    const position = ` ${highlighted + 1} of ${suggestions.length} `
    const start = columns - 2 - widthOf(position)
    if (start > 0) {
      put(outside, start, rows - 1, position, { fg: theme.muted })
    }
  }
}
