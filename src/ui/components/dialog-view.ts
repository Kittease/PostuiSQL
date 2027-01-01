// Draws the dialog over the panels.
import { center, type Key, type Rect, Dialog as Trap, truncate, widthOf, wrap } from "tui"
import { visible } from "../../core/index.ts"
import { type Area, drawOverlay, put } from "../draw.ts"
import type { AppState } from "../state.ts"
import { overlayTheme } from "../theme.ts"
import {
  type ConfirmDialog,
  cancelDialog,
  changeField,
  type Dialog,
  type FieldState,
  type FormDialog,
  type FormNote,
  isInLines,
  isTyped,
  openedDialog,
  pasteInForm,
  rowsBelow,
  type SelectDialog,
} from "./dialog.ts"
import type { FormSuggestions } from "./form-suggestions.ts"
import { drawList, putLabel, type RowArea } from "./list-view.ts"
import { drawSuggestionList } from "./suggestion-list.ts"
import { drawTextField, drawTextLines } from "./text-field.ts"

/** The rows and the columns of the box around its content. */
const frameRows = 2
const frameColumns = 4

/** The content of a box: its message, then what the user acts on. */
interface Content {
  /** The columns it would like. */
  readonly columns: number
  /** The rows below the message, in a box of that many columns. */
  readonly rows: (columns: number) => number
  /** How many of them the message leaves, however long it is. */
  readonly least: number
  readonly draw: (area: Area) => void
}

/** The part of an area from that row down. */
function below(area: Area, row: number): Area {
  const { frame, theme, rect } = area
  const { x, y, columns, rows } = rect
  return { frame, theme, rect: { x, y: y + row, columns, rows: Math.max(0, rows - row) } }
}

/** Draws the rows of the body in view, and how many others there are in the row below them. */
function drawBody(area: Area, dialog: ConfirmDialog): void {
  const { frame, theme, rect } = area
  const { body, view } = dialog
  if (body === null) {
    return
  }
  const { x, y, columns } = rect
  const rows = Math.min(body.rows, Math.max(0, rect.rows - 1))
  if (rows !== view.rows) {
    view.rows = rows
    // The hint line is drawn before: it did not know whether there is something to scroll.
    frame.redraw()
  }
  view.first = Math.min(view.first, body.rows - view.rows)
  const inside: Rect = { x, y, columns, rows: view.rows }
  body.draw({ frame, theme: overlayTheme(theme), rect: inside }, view.first)
  const below = rowsBelow(dialog)
  const others = [
    ...(view.first > 0 ? [`↑ ${view.first} more`] : []),
    ...(below > 0 ? [`↓ ${below} more`] : []),
  ]
  put(area, 0, view.rows, others.join("  "), { fg: theme.muted, bg: theme.overlay })
}

function confirmContent(dialog: ConfirmDialog): Content {
  const { yes, no, accepting, danger, body } = dialog
  // Brackets too, so that the button Enter presses does not depend on colours.
  const button = (label: string, on: boolean) => (on ? `[ ${label} ]` : `  ${label}  `)
  const accept = yes === null ? "" : button(yes, accepting)
  const refuse = button(no, !accepting)
  // The body has a row below it, for what is out of view.
  const rows = body === null ? 1 : body.rows + 2
  return {
    columns: Math.max(widthOf(accept + refuse) + 1, body?.columns ?? 0),
    rows: () => rows,
    least: Math.min(rows, 6),
    draw: (area) => {
      const { frame, theme, rect } = area
      const { x, y, columns } = rect
      const last = rect.rows - 1
      drawBody({ frame, theme, rect: { x, y, columns, rows: last } }, dialog)
      const on = { fg: theme.onCursor, bg: theme.cursor, bold: true }
      const color = danger ? theme.error : theme.text
      const end = put(area, 0, last, accept, accepting ? on : { fg: color, bg: theme.overlay })
      const start = yes === null ? 0 : end + 1
      put(area, start, last, refuse, accepting ? { bg: theme.overlay } : on)
    },
  }
}

function selectContent({ list }: SelectDialog): Content {
  const typing = list.search.origin !== null
  // What is searched for is typed on a row of its own.
  const rows = list.items.length + (typing ? 1 : 0)
  return {
    columns: Math.max(...list.items.map((item) => widthOf(item.label))) + 2,
    rows: () => rows,
    least: Math.min(rows, 3),
    draw: ({ frame, theme, rect }) => {
      const drawRow = (row: RowArea) => {
        // A mark too, so that the cursor does not depend on colours.
        put(row, 0, 0, row.index === list.visible[list.cursor] ? "›" : " ")
        putLabel(row, 2, row.rect.columns - 2)
      }
      const inside: Area = { frame, theme: overlayTheme(theme), rect }
      drawList(inside, list, { focused: true, empty: "", drawRow })
    },
  }
}

/** The rows of a field for a text of several lines. */
const textRows = 6

/** A row of a form: a row of a field, or a line of what is wrong with it. */
interface FormRow {
  readonly field: number
  /** Null for the field itself. */
  readonly error: string | null
}

function drawChoice(area: Area, field: FieldState, focused: boolean): void {
  const { theme, rect } = area
  const { value, options } = field
  const label = options.find((option) => option.value === value)?.label ?? value
  const style = focused ? { fg: theme.onCursor, bg: theme.cursor } : { bg: theme.overlay }
  put(area, 0, 0, `‹ ${truncate(label, Math.max(0, rect.columns - 4))} ›`, style)
}

/** Draws what a form says on the last rows of an area. Returns the rows left above it. */
function drawNote(area: Area, note: FormNote): number {
  const { theme, rect } = area
  // The field with the cursor and what is wrong with it need two rows, and an empty one follows.
  const lines = messageLines(note.text, rect.columns, Math.max(1, rect.rows - 3))
  const colors = {
    info: theme.text,
    success: theme.success,
    warning: theme.warning,
    error: theme.error,
  }
  const start = rect.rows - lines.length
  for (const [row, line] of lines.entries()) {
    put(area, 0, start + row, line, { fg: colors[note.level], bg: theme.overlay })
  }
  return Math.max(1, start - 1)
}

/** Draws what is suggested in a field next to its row, over the form and as far as there is room. */
function drawSuggestions(around: Area, place: Rect, suggestions: FormSuggestions): void {
  const { items, highlighted } = suggestions
  drawSuggestionList(around, {
    count: items.length,
    lineAt: (index) => ({
      label: visible(items[index]?.value ?? ""),
      detail: visible(items[index]?.detail ?? ""),
      marker: null,
      special: false,
    }),
    highlighted,
    total: String(items.length),
    x: place.x,
    line: place.y,
  })
}

/** @param work where the suggestions of a field can go. */
function formContent(dialog: FormDialog, work: Rect): Content {
  const { fields, focused, note } = dialog
  const labels = Math.max(0, ...fields.map((field) => widthOf(field.label)))
  // Without labels, a prompt has the whole width.
  const startOf = (columns: number) => (labels === 0 ? 0 : Math.min(labels, columns >> 1) + 4)
  const linesOf = (columns: number) => {
    const lines: FormRow[] = []
    for (const [index, field] of fields.entries()) {
      for (let row = 0; row < (field.kind === "lines" ? textRows : 1); row++) {
        lines.push({ field: index, error: null })
      }
      if (field.error !== "") {
        for (const error of wrap(field.error, Math.max(1, columns - startOf(columns)))) {
          lines.push({ field: index, error })
        }
      }
    }
    return lines
  }
  const wished = 60
  return {
    columns: wished,
    rows: (columns) =>
      linesOf(columns).length + (note === null ? 0 : wrap(note.text, columns).length + 1),
    least: Math.min(linesOf(wished).length + (note === null ? 0 : 2), 3),
    draw: (area) => {
      const { frame, theme, rect } = area
      const rows = note === null ? rect.rows : drawNote(area, note)
      const lines = linesOf(rect.columns)
      // The field with the cursor is always in view, with as much of what is wrong as there is room.
      const last = lines.findLastIndex((line) => line.field === focused)
      const own = lines.findIndex((line) => line.field === focused)
      const first = Math.min(Math.max(0, own), Math.max(0, last - rows + 1))
      const start = startOf(rect.columns)
      const shown = lines.slice(first, first + rows)
      let current: Rect | null = null
      for (const [row, line] of shown.entries()) {
        const field = fields[line.field]
        const above = row === 0 ? undefined : shown[row - 1]
        // The first row in view of a field draws all of it.
        const isDrawn = line.error === null && above?.field === line.field
        if (field === undefined || isDrawn) {
          continue
        }
        const place: Rect = {
          x: rect.x + start,
          y: rect.y + row,
          columns: rect.columns - start,
          rows: 1,
        }
        const inside: Area = { frame, theme, rect: place }
        if (line.error !== null) {
          const text = truncate(line.error, place.columns)
          put(inside, 0, 0, text, { fg: theme.error, bg: theme.overlay })
          continue
        }
        const on = line.field === focused
        current = on ? place : current
        if (labels > 0) {
          const label = `${on ? "›" : " "} ${truncate(field.label, start - 4)}`
          const fg = on ? theme.focus : theme.text
          put(area, 0, row, label, { fg, bg: theme.overlay, bold: on })
        }
        // Two forms in a row do not share the cursors of their fields, nor does a form with what it
        // was before a paste or a suggestion filled it.
        const id = `dialog-${dialog.serial % 2}-${dialog.filled % 2}.${line.field}`
        const label = field.label === "" ? dialog.title : field.label
        if (field.kind === "lines") {
          const own = shown.filter((one) => one.field === line.field && one.error === null)
          const { x, y, columns } = place
          const box: Area = { frame, theme, rect: { x, y, columns, rows: own.length } }
          drawTextLines(box, {
            id,
            label,
            value: field.value,
            placeholder: field.placeholder,
            focused: on,
            onChange: (value) => changeField(dialog, field, value),
          })
        } else if (isTyped(field)) {
          drawTextField(inside, {
            id,
            label,
            value: field.value,
            placeholder: field.placeholder,
            focused: on,
            secret: field.kind === "password",
            onChange: (value) => changeField(dialog, field, value),
          })
        } else {
          drawChoice(inside, field, on)
        }
      }
      // Last, over the other fields.
      const suggestions = fields[focused]?.suggestions ?? null
      if (suggestions !== null && current !== null) {
        drawSuggestions({ frame, theme, rect: work }, current, suggestions)
      }
    },
  }
}

function contentOf(dialog: Dialog, work: Rect): Content {
  return dialog.kind === "confirm"
    ? confirmContent(dialog)
    : dialog.kind === "select"
      ? selectContent(dialog)
      : formContent(dialog, work)
}

/** Cuts a message to a number of rows. The last one says when there was more. */
function messageLines(message: string, columns: number, rows: number): string[] {
  const lines = message === "" ? [] : wrap(message, columns)
  if (lines.length <= rows) {
    return lines
  }
  const last = lines[rows - 1] ?? ""
  return [...lines.slice(0, Math.max(0, rows - 1)), `${truncate(last, columns - 1)}…`]
}

/** The keys that a text of several lines has its own use for. */
const lineKeys = ["enter", "up", "down"]

/**
 * Draws the dialog that is open, if there is one, over the panels. While it is there, every key
 * goes to `onKey` first, then to the text field with the cursor, and to nothing behind. Only a text
 * of several lines takes `Enter` and the arrows before.
 */
export function drawDialog(area: Area, state: AppState, onKey: (key: Key) => boolean): void {
  const dialog = openedDialog(state)
  if (dialog === null) {
    return
  }
  const { frame, theme, rect } = area
  // The two lines at the bottom stay visible: they have the keys.
  const { x, y, columns } = rect
  const work: Rect = { x, y, columns, rows: Math.max(0, rect.rows - 2) }
  const content = contentOf(dialog, work)
  const { title, message } = dialog
  const danger = dialog.kind === "confirm" && dialog.danger
  // Sentences are hard to read on long lines. Rows are not.
  const limit = dialog.kind === "confirm" && dialog.body !== null ? 120 : 72
  const widest = Math.min(limit, columns - 4) - frameColumns
  const natural = Math.max(content.columns, widthOf(title) + 2, 36, Math.min(widthOf(message), 60))
  const inner = Math.min(natural, widest)
  const room = work.rows - 2 - frameRows
  // The message leaves the rows the content cannot do without, and a line between them.
  const contentRows = content.rows(inner)
  const lines = messageLines(message, inner, room - content.least - 1)
  const start = lines.length === 0 ? 0 : lines.length + 1
  const rows = Math.min(start + contentRows, room)
  const box = center(work, inner + frameColumns, rows + frameRows)

  Trap.Root(
    frame,
    {
      id: "dialog",
      label: title,
      title,
      open: true,
      // The box is drawn here, like the one of the help.
      glyphs: { border: "none" },
      keys: (key) =>
        !(isInLines(state) && lineKeys.includes(key.name)) &&
        (onKey(key) || (key.name === "paste" && pasteInForm(state, key.text))),
      // Escape is an action of the dialog. This is for agents, and for when it has no key.
      onOpenChange: (open) => {
        if (!open) {
          cancelDialog(state)
        }
      },
    },
    (root) =>
      Trap.Content(root, box, () => {
        const outside: Area = { frame, theme, rect: box }
        const inside = drawOverlay(outside, title, danger ? theme.error : theme.focus)
        for (const [row, line] of lines.entries()) {
          put(inside, 0, row, line, { bg: theme.overlay })
        }
        content.draw(below(inside, start))
      }),
  )
}
