// How a value becomes the text of a cell.
import { type Color, truncate, widthOf } from "tui"
import { type Value, visible } from "../../core/index.ts"
import type { Theme } from "../theme.ts"
import type { GridColumn } from "./columns.ts"

/** A cell ready to be drawn. The grid cuts the text to the column and adds the background. */
export interface CellLook {
  /** On one line, without control characters. */
  readonly text: string
  /** What stays whole after the text when it is cut, such as a size. Often empty. */
  readonly tail: string
  /** The colour of the text. The tail is muted. */
  readonly color: Color
  readonly italic: boolean
}

/** Draws a value of a column. It is called for each visible cell, at each frame. */
export type CellRenderer = (value: Value, column: GridColumn, theme: Theme) => CellLook

/** Stands for the text that is left out. */
const ellipsis = "…"

/** Stands for empty text, which would look like an empty cell. */
const emptyText = "''"

/** After a value that points to a row of another table. */
const followMarker = " →"

/** More characters than the widest column shows, so that a long value costs as much as a short. */
const readCharacters = 200

/** How much of a JSON value is read to find that many characters which are not spaces. */
const readJson = 2000

/** How many bytes of a `bytea` are shown. */
const shownBytes = 8

/** The start of a text on one line, with a mark when there is more. */
function startOf(value: string): string {
  if (value.length <= readCharacters) {
    return visible(value)
  }
  // The cut can fall between the two halves of a character.
  const start = value.slice(0, readCharacters).replace(/[\ud800-\udbff]$/, "")
  return visible(start) + ellipsis
}

/** The start of a JSON value, without the spaces and the lines between its parts. */
function startOfJson(value: string): string {
  const read = value.slice(0, readJson)
  let compact = ""
  let quoted = false
  let at = 0
  while (at < read.length && compact.length <= readCharacters) {
    const character = read.charAt(at++)
    if (quoted && character === "\\") {
      compact += character + read.charAt(at++)
      continue
    }
    if (character === '"') {
      quoted = !quoted
    }
    if (quoted || !" \t\r\n".includes(character)) {
      compact += character
    }
  }
  const whole = compact.length > readCharacters || value.length <= readJson
  return startOf(whole ? compact : compact + ellipsis)
}

/** Writes a size as PostgreSQL does, with 1024 bytes in a kB. Never more than the real size. */
export function formatSize(bytes: number): string {
  let size = bytes
  let unit = "B"
  for (const next of ["kB", "MB", "GB"]) {
    if (size < 1024) {
      break
    }
    size /= 1024
    unit = next
  }
  return `${size < 10 ? Math.floor(size * 10) / 10 : Math.floor(size)} ${unit}`
}

/** The time zone and the era at the end of a timestamp. */
const zone = /(?:[+-]\d\d(?::\d\d){0,2})?(?: BC)?$/

/** What a value looks like, before the marker of a reference. */
function lookOf(value: string, column: GridColumn, theme: Theme): CellLook {
  if (value === "") {
    return { text: emptyText, tail: "", color: theme.muted, italic: false }
  }
  const { kind } = column
  if (kind === "boolean" && (value === "t" || value === "f")) {
    return value === "t"
      ? { text: "✓ true", tail: "", color: theme.success, italic: false }
      : { text: "✗ false", tail: "", color: theme.muted, italic: false }
  }
  if (kind === "bytea" && value.startsWith("\\x")) {
    const size = (value.length - 2) / 2
    const bytes = value.slice(0, 2 + 2 * shownBytes)
    const text = size > shownBytes ? bytes + ellipsis : bytes
    return { text, tail: ` ${formatSize(size)}`, color: theme.text, italic: false }
  }
  if (kind === "timestamp" && value.length <= readCharacters && value.includes(":")) {
    const text = value.replace(zone, "")
    return { text, tail: value.slice(text.length), color: theme.text, italic: false }
  }
  if (kind === "json") {
    return { text: startOfJson(value), tail: "", color: theme.syntax.function, italic: false }
  }
  const color =
    kind === "array" ? theme.syntax.function : kind === "enum" ? theme.syntax.keyword : theme.text
  return { text: startOf(value), tail: "", color, italic: false }
}

/** Draws values by the kind of their column. `nullText` is what NULL looks like. */
export function cellRenderer(nullText: string): CellRenderer {
  const shownNull = visible(nullText)
  return (value, column, theme) => {
    if (value === null) {
      return { text: shownNull, tail: "", color: theme.muted, italic: true }
    }
    const { text, tail, color, italic } = lookOf(value, column, theme)
    return { text, tail: column.reference ? tail + followMarker : tail, color, italic }
  }
}

/**
 * Draws values as `cellRenderer` does, with the text for NULL that `nullText` gives at each frame:
 * that of the settings in force, which can change while a grid is open.
 */
export function liveCellRenderer(nullText: () => string): CellRenderer {
  let current = nullText()
  let draw = cellRenderer(current)
  return (value, column, theme) => {
    const wanted = nullText()
    if (wanted !== current) {
      current = wanted
      draw = cellRenderer(wanted)
    }
    return draw(value, column, theme)
  }
}

/** What stands for the default of a column, which only the server knows. */
export function defaultLook(theme: Theme): CellLook {
  return { text: "DEFAULT", tail: "", color: theme.muted, italic: true }
}

/** The width that shows a whole cell. */
export function cellWidth({ text, tail }: CellLook): number {
  return widthOf(text + tail)
}

/** Cuts a cell to a width. The tail is only left out where no text could stand before it. */
export function fitCell(look: CellLook, width: number): CellLook {
  const { text, tail, color, italic } = look
  const room = width - widthOf(tail)
  return room < 1
    ? { text: truncate(text, width), tail: "", color, italic }
    : { text: truncate(text, room), tail, color, italic }
}
