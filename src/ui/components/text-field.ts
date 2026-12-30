// The fields to type in: a line of text, or several.
import { Input, paint, Textarea, text } from "tui"
import type { Area } from "../draw.ts"
import { clusterCount, columnAt } from "../editor/graphemes.ts"

/** What a text field shows, and what it is told to do. */
export interface TextFieldOptions {
  /** Tells it apart from the others on the screen. Its cursor is kept as long as it is drawn. */
  readonly id: string
  /** What it is called, for agents. */
  readonly label: string
  readonly value: string
  readonly placeholder: string
  /** Whether it has the cursor and takes the keys. */
  readonly focused: boolean
  /** Whether each character is drawn as a dot, and the value hidden from agents. */
  readonly secret: boolean
  readonly onChange: (value: string) => void
}

/** Draws a text field on the first row of the area. */
export function drawTextField(area: Area, options: TextFieldOptions): void {
  const { frame, theme } = area
  const { id, label, value, placeholder, focused, secret, onChange } = options
  const rect = { x: area.rect.x, y: area.rect.y, columns: area.rect.columns, rows: 1 }
  // Without a background of its own, the field is underlined to show where it is.
  const underline = theme.background === theme.overlay
  const style = { fg: theme.text, bg: theme.background, underline }
  paint(frame, rect, style)
  const props = {
    id,
    label,
    value,
    placeholder,
    style,
    focusable: focused,
    onValueChange: onChange,
  }
  if (!secret) {
    Input.Root(frame, props, (root) => Input.Field(root, rect))
    return
  }
  Input.Root(frame, { ...props, agent: "secret" }, (root) =>
    Input.Field(root, rect, (field) => {
      const cursor = columnAt(value, Math.min(field.state.cursor, value.length))
      // The column after the text is where the cursor is at its end.
      const offset = Math.max(0, cursor - rect.columns + 1)
      const dots = "•".repeat(Math.max(0, clusterCount(value) - offset))
      if (value === "") {
        text(frame, rect.x, rect.y, placeholder, { ...style, fg: theme.muted }, rect)
      }
      text(frame, rect.x, rect.y, dots, style, rect)
      if (field.focused) {
        frame.cursor = { x: rect.x + cursor - offset, y: rect.y }
      }
    }),
  )
}

/** Draws a field for a text of several lines, as high as the area. It scrolls with its cursor. */
export function drawTextLines(area: Area, options: Omit<TextFieldOptions, "secret">): void {
  const { frame, theme, rect } = area
  const { id, label, value, placeholder, focused, onChange } = options
  const underline = theme.background === theme.overlay
  const style = { fg: theme.text, bg: theme.background, underline }
  paint(frame, rect, style)
  Textarea.Root(
    frame,
    {
      id,
      label,
      value,
      placeholder,
      style,
      // Not `disabled`, which would dim the text.
      readOnly: !focused,
      onValueChange: onChange,
    },
    (root) => Textarea.Field(root, rect),
  )
}
