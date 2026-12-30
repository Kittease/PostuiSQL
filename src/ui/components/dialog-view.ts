// Draws the dialog over the panels.
import { center, type Key, type Rect, Dialog as Trap, truncate, widthOf, wrap } from "tui"
import { type Area, drawOverlay, put } from "../draw.ts"
import type { AppState } from "../state.ts"
import { overlayTheme } from "../theme.ts"
import {
  type ConfirmDialog,
  cancelDialog,
  type Dialog,
  type FieldState,
  type FormDialog,
  isTyped,
  openedDialog,
  type SelectDialog,
} from "./dialog.ts"
import { drawList, putLabel, type RowArea } from "./list-view.ts"
import { drawTextField } from "./text-field.ts"

/** The rows and the columns of the box around its content. */
const frameRows = 2
const frameColumns = 4

/** The content of a box: its message, then what the user acts on. */
interface Content {
  /** The columns it would like. */
  readonly columns: number
  /** The rows below the message. */
  readonly rows: number
  readonly draw: (area: Area) => void
}

/** The part of an area from that row down. */
function below(area: Area, row: number): Area {
  const { frame, theme, rect } = area
  const { x, y, columns, rows } = rect
  return { frame, theme, rect: { x, y: y + row, columns, rows: Math.max(0, rows - row) } }
}

function confirmContent(dialog: ConfirmDialog): Content {
  const { yes, no, accepting, danger } = dialog
  // Brackets too, so that the button Enter presses does not depend on colours.
  const button = (label: string, on: boolean) => (on ? `[ ${label} ]` : `  ${label}  `)
  const accept = button(yes, accepting)
  const refuse = button(no, !accepting)
  return {
    columns: widthOf(accept + refuse) + 1,
    rows: 1,
    draw: (area) => {
      const { theme } = area
      const on = { fg: theme.onCursor, bg: theme.cursor, bold: true }
      const color = danger ? theme.error : theme.text
      const end = put(area, 0, 0, accept, accepting ? on : { fg: color, bg: theme.overlay })
      put(area, end + 1, 0, refuse, accepting ? { bg: theme.overlay } : on)
    },
  }
}

function selectContent({ list }: SelectDialog): Content {
  const typing = list.search.origin !== null
  return {
    columns: Math.max(...list.items.map((item) => widthOf(item.label))) + 2,
    // What is searched for is typed on a row of its own.
    rows: list.items.length + (typing ? 1 : 0),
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

/** A row of a form: a field, or what is wrong with it. */
interface FormRow {
  readonly field: number
  readonly error: boolean
}

function drawChoice(area: Area, field: FieldState, focused: boolean): void {
  const { theme, rect } = area
  const { value, options } = field
  const label = options.find((option) => option.value === value)?.label ?? value
  const style = focused ? { fg: theme.onCursor, bg: theme.cursor } : { bg: theme.overlay }
  put(area, 0, 0, `‹ ${truncate(label, Math.max(0, rect.columns - 4))} ›`, style)
}

function formContent(dialog: FormDialog): Content {
  const { fields, focused } = dialog
  const lines: FormRow[] = []
  for (const [index, field] of fields.entries()) {
    lines.push({ field: index, error: false })
    if (field.error !== "") {
      lines.push({ field: index, error: true })
    }
  }
  const labels = Math.max(0, ...fields.map((field) => widthOf(field.label)))
  return {
    columns: 60,
    rows: lines.length,
    draw: (area) => {
      const { frame, theme, rect } = area
      const { rows } = rect
      // The field with the cursor and what is wrong with it are always in view.
      const last = lines.findLastIndex((line) => line.field === focused)
      const first = Math.max(0, last - rows + 1)
      // Without labels, a prompt has the whole width.
      const start = labels === 0 ? 0 : Math.min(labels, rect.columns >> 1) + 4
      for (const [row, line] of lines.slice(first, first + rows).entries()) {
        const field = fields[line.field]
        if (field === undefined) {
          continue
        }
        const place: Rect = {
          x: rect.x + start,
          y: rect.y + row,
          columns: rect.columns - start,
          rows: 1,
        }
        const inside: Area = { frame, theme, rect: place }
        if (line.error) {
          put(inside, 0, 0, truncate(field.error, place.columns), {
            fg: theme.error,
            bg: theme.overlay,
          })
          continue
        }
        const on = line.field === focused
        if (labels > 0) {
          const label = `${on ? "›" : " "} ${truncate(field.label, start - 4)}`
          const fg = on ? theme.focus : theme.text
          put(area, 0, row, label, { fg, bg: theme.overlay, bold: on })
        }
        if (isTyped(field)) {
          drawTextField(inside, {
            // Two forms in a row do not share the cursors of their fields.
            id: `dialog-${dialog.serial % 2}.${line.field}`,
            label: field.label === "" ? dialog.title : field.label,
            value: field.value,
            placeholder: field.placeholder,
            focused: on,
            secret: field.kind === "password",
            onChange: (value) => {
              field.value = value
              field.error = ""
            },
          })
        } else {
          drawChoice(inside, field, on)
        }
      }
    },
  }
}

function contentOf(dialog: Dialog): Content {
  return dialog.kind === "confirm"
    ? confirmContent(dialog)
    : dialog.kind === "select"
      ? selectContent(dialog)
      : formContent(dialog)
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

/**
 * Draws the dialog that is open, if there is one, over the panels. While it is there, every key
 * goes to `onKey` first, then to the text field with the cursor, and to nothing behind.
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
  const content = contentOf(dialog)
  const { title, message } = dialog
  const danger = dialog.kind === "confirm" && dialog.danger
  const widest = Math.min(72, columns - 4) - frameColumns
  const natural = Math.max(content.columns, widthOf(title) + 2, 36, Math.min(widthOf(message), 60))
  const inner = Math.min(natural, widest)
  const room = work.rows - 2 - frameRows
  // The message leaves at least three rows, or what the content needs, and a line between them.
  const lines = messageLines(message, inner, room - Math.min(3, content.rows) - 1)
  const start = lines.length === 0 ? 0 : lines.length + 1
  const rows = Math.min(start + content.rows, room)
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
      keys: onKey,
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
