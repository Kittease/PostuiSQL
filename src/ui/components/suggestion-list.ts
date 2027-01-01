// The box with what can be typed next: the names in the SQL editor, the values in a cell or a
// field of a form.
import { type Color, drawBox, paint, type Rect, truncate, widthOf } from "tui"
import { type Area, put } from "../draw.ts"
import { cursorTheme, overlayTheme } from "../theme.ts"

/** The most suggestions in view. */
const maxRows = 8

/** The widest name and the widest detail. Longer ones are cut. */
const maxLabel = 40
const maxDetail = 32

/** How many suggestions are measured to choose the width, which then stays while moving. */
const measured = 200

/** The border and the space on both sides of a row. */
const frameColumns = 4

/** The columns of the marker with the space after it. */
const markerColumns = 2

/** The letter that tells what a suggestion is, so that it does not rely on colours. */
export interface SuggestionMarker {
  readonly letter: string
  readonly color: Color
}

/** A suggestion as it is drawn: its texts have no control characters. */
export interface SuggestionLine {
  readonly label: string
  /** More about it, or an empty text. */
  readonly detail: string
  /** All the suggestions of a list have one, or none. */
  readonly marker: SuggestionMarker | null
  /** Whether the label is a word for something else than a text, such as NULL. */
  readonly special: boolean
}

/** What to draw. */
export interface SuggestionList {
  readonly count: number
  /** Describes one of them. It is only called for those in view and to choose the width. */
  readonly lineAt: (index: number) => SuggestionLine
  /** The one that would be accepted, or -1. */
  readonly highlighted: number
  /** How many there are, for the border, when they are not all in view. */
  readonly total: string
  /** The column of the screen where the labels start, if there is room. */
  readonly x: number
  /** The row of the screen that the box is next to and never covers. */
  readonly line: number
}

/**
 * Gives the indexes of the labels that have a text, whatever its case and the spaces around it: those
 * that start with it, then the others.
 */
export function bestMatches(labels: readonly string[], text: string): number[] {
  const wanted = text.trim().toLowerCase()
  const first: number[] = []
  const others: number[] = []
  for (const [index, label] of labels.entries()) {
    const at = label.toLowerCase().indexOf(wanted)
    if (at === 0) {
      first.push(index)
    } else if (at > 0) {
      others.push(index)
    }
  }
  return [...first, ...others]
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

/** Draws a list inside the area, with the highlighted suggestion in view. */
export function drawSuggestionList(area: Area, list: SuggestionList): void {
  const { frame, rect } = area
  const { count: length, lineAt, highlighted } = list
  const wanted = Math.min(maxRows, length) + 2
  const { y, rows } = placePopup(list.line, wanted, rect.y, rect.y + rect.rows)
  const count = rows - 2
  if (count < 1 || length === 0) {
    return
  }
  let label = 0
  let detail = 0
  let marker = 0
  for (let index = 0; index < Math.min(measured, length); index++) {
    const line = lineAt(index)
    label = Math.max(label, widthOf(line.label))
    detail = Math.max(detail, widthOf(line.detail))
    marker = line.marker === null ? marker : markerColumns
  }
  label = Math.min(maxLabel, label)
  detail = Math.min(maxDetail, detail)
  const gap = detail === 0 ? 0 : 2
  const columns = Math.min(rect.columns, frameColumns + marker + label + gap + detail)
  // The border, a space and the marker are before the names.
  const wantedX = list.x - 2 - marker
  const x = Math.max(rect.x, Math.min(wantedX, rect.x + rect.columns - columns))
  const box: Rect = { x, y, columns, rows }

  const theme = overlayTheme(area.theme)
  const outside: Area = { frame, theme, rect: box }
  const surface = { bg: theme.background, fg: theme.focus }
  paint(frame, box, surface)
  drawBox(frame.cells, box, { border: "rounded", style: frame.styles.style(surface) })

  // The highlighted row stays in the middle, except near both ends.
  const first = Math.max(0, Math.min(highlighted - (count >> 1), length - count))
  for (let index = first; index < Math.min(first + count, length); index++) {
    const one = lineAt(index)
    const current = index === highlighted
    const colors = current ? cursorTheme(theme) : theme
    const row: Rect = { x: x + 1, y: y + 1 + index - first, columns: columns - 2, rows: 1 }
    const line: Area = { frame, theme: colors, rect: row }
    paint(frame, row, { bg: colors.background })
    if (one.marker !== null) {
      const { letter, color } = one.marker
      put(line, 1, 0, letter, { fg: current ? colors.text : color, bold: true })
    }
    const start = 1 + marker
    const room = row.columns - 1 - start
    put(line, start, 0, truncate(one.label, Math.min(label, Math.max(0, room))), {
      bold: current,
      italic: one.special,
    })
    const left = room - label - gap
    if (left > 0) {
      const text = truncate(one.detail, Math.min(detail, left))
      put(line, start + label + gap, 0, text, { fg: colors.muted })
    }
  }
  if (length > count) {
    const position = highlighted < 0 ? ` ${list.total} ` : ` ${highlighted + 1} of ${list.total} `
    const start = columns - 2 - widthOf(position)
    if (start > 0) {
      put(outside, start, rows - 1, position, { fg: theme.muted })
    }
  }
}
