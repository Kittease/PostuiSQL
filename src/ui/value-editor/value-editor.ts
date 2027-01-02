// Editing a value over the panels, on as many lines as it needs. As in its cell, nothing is written
// to the database: a value that is confirmed goes into the queue of changes.
import type { Key } from "tui"
import {
  type Codec,
  type NewValue,
  type TextLanguage,
  type Value,
  visible,
} from "../../core/index.ts"
import { notify } from "../actions.ts"
import {
  cellToEdit,
  openCellEditor,
  queueValue,
  type Refused,
  textOf,
  valueFromText,
} from "../cell-editor/cell-editor.ts"
import type { CellTarget } from "../cell-editor/target.ts"
import type { Range, TextBuffer } from "../editor/buffer.ts"
import { createEditor, type EditorState, isModified } from "../editor/editor.ts"
import type { VimOptions, VimResult } from "../editor/vim.ts"
import { cellRenderer, cellWidth } from "../grid/cells.ts"
import type { AppState } from "../state.ts"
import { prettyArray, sameArray } from "./array.ts"
import { jsonHighlighter, plainHighlighter } from "./highlight.ts"
import { compactJson, type JsonProblem, jsonProblem, prettyJson } from "./json.ts"

/** The name of the editor in the contexts of the keymap. */
export const valueEditorComponent = "value-editor"

/** The line breaks of a text: always the same one, or null when it mixes several. */
function lineBreakOf(text: string): "\n" | "\r\n" | null {
  if (!text.includes("\r")) {
    return "\n"
  }
  return /\r(?!\n)|(?<!\r)\n/.test(text) ? null : "\r\n"
}

/** Lays out a value for editing. What is not valid stays as it is. */
function pretty(codec: Codec, text: string): string {
  if (codec.kind === "json") {
    return jsonProblem(text) === null ? prettyJson(text) : text
  }
  return codec.kind === "array" ? prettyArray(codec, text) : text
}

/** A value while it is edited over the panels. */
export class ValueEditor {
  readonly target: CellTarget
  readonly editor: EditorState
  /** What the text is written in. */
  readonly language: TextLanguage
  /** What the text was laid out from, or null for NULL and the default. */
  readonly #value: Value
  /** What ends the lines of the value. The text of the editor only has `\n`. */
  readonly #lineBreak: "\n" | "\r\n"
  /** Why the value was refused, for the lines it was found in. */
  #problem: { readonly message: string; readonly lines: readonly string[] } | null = null

  /** `options` are those of the SQL editor, so that both have the same keys and the same register. */
  constructor(target: CellTarget, options: VimOptions) {
    const { codec, current } = target
    const { kind } = codec
    this.target = target
    this.#value = current.kind === "value" ? current.value : null
    this.language = kind === "json" ? "json" : "text"
    // In JSON, a line break of the value is only a space between two parts.
    this.#lineBreak = kind === "json" ? "\n" : (lineBreakOf(this.#value ?? "") ?? "\n")
    const text = this.#value === null ? "" : pretty(codec, textOf(this.#value, codec))
    this.editor = createEditor(
      text,
      {
        ...options,
        format: (buffer) => this.#format(buffer),
        // The whole value, wherever `==` is typed.
        linesToFormat: (buffer): Range => ({ start: { line: 0, column: 0 }, end: buffer.end }),
        // A value is no SQL.
        statements: () => [],
        // Its marks are its own: it is over the buffers, and goes away with them.
        withMark: () => undefined,
      },
      kind === "json" ? jsonHighlighter : plainHighlighter,
    )
  }

  /** Whether the text is not the one that was opened. */
  get modified(): boolean {
    return isModified(this.editor)
  }

  /** Why the value was refused, until the text changes. */
  get problem(): string | null {
    const { lines } = this.editor.vim.buffer
    return this.#problem !== null && this.#problem.lines === lines ? this.#problem.message : null
  }

  /** What the cell holds in place of a text, as long as none was typed. */
  get special(): "NULL" | "DEFAULT" | null {
    return this.#value !== null || this.modified
      ? null
      : this.target.current.kind === "default"
        ? "DEFAULT"
        : "NULL"
  }

  /** Takes a key, as the SQL editor does. */
  handle(key: Key): VimResult {
    return this.editor.vim.handle(key)
  }

  /** What to queue, or null when it cannot be: `problem` then says why, and the cursor is there. */
  confirm(): NewValue | null {
    const { vim } = this.editor
    const { target } = this
    if (!this.modified) {
      // Not read again, which could write the same value in another way.
      return target.current
    }
    const { text } = vim.buffer
    const { original, codec } = target
    let result: NewValue | Refused
    if (codec.kind === "json") {
      const problem = jsonProblem(text)
      if (problem !== null) {
        this.#refuse(this.#describe(vim.buffer, problem))
        vim.leaveVisual()
        vim.moveTo(vim.buffer.positionAt(problem.offset))
        return null
      }
      const compact = compactJson(text)
      result =
        original !== null && compactJson(original) === compact
          ? { kind: "value", value: original }
          : valueFromText(original, codec, compact)
    } else {
      const typed = this.#lineBreak === "\n" ? text : text.replaceAll("\n", this.#lineBreak)
      result =
        codec.kind === "array" && original !== null && sameArray(codec, original, typed)
          ? { kind: "value", value: original }
          : valueFromText(original, codec, typed)
    }
    if (result.kind === "refused") {
      this.#refuse(result.message)
      return null
    }
    return result
  }

  #describe(buffer: TextBuffer, { offset, message }: JsonProblem): string {
    const { line, column } = buffer.positionAt(offset)
    return `Line ${line + 1}, column ${column + 1}: ${message}`
  }

  #refuse(message: string): void {
    this.#problem = { message, lines: this.editor.vim.buffer.lines }
  }

  /** What `=` does: lays out the whole value again, or says why it cannot. */
  #format(buffer: TextBuffer): void {
    const { text } = buffer
    const { codec } = this.target
    const problem = codec.kind === "json" ? jsonProblem(text) : null
    if (problem !== null) {
      this.#refuse(this.#describe(buffer, problem))
      return
    }
    buffer.replace({ start: { line: 0, column: 0 }, end: buffer.end }, pretty(codec, text))
  }
}

/** Whether the grid cuts the value under its cursor, or writes its line breaks as escapes. */
function needsRoom({ grid, theme }: AppState, { codec, current }: CellTarget): boolean {
  const column = grid?.columns[grid.column]
  const { kind } = codec
  if (
    grid === null ||
    column === undefined ||
    (kind !== "json" && kind !== "text" && kind !== "array") ||
    current.kind === "default" ||
    current.value === null
  ) {
    return false
  }
  if (kind !== "json" && current.value.includes("\n")) {
    return true
  }
  const look = cellRenderer("")(current.value, column, theme)
  return cellWidth(look) > (grid.cursorPlace?.cell.columns ?? 0)
}

/** Whether the editor would change the line breaks of a value, which it cannot all keep. */
function losesLineBreaks({ codec, current }: CellTarget): boolean {
  return (
    codec.kind !== "json" &&
    current.kind === "value" &&
    current.value !== null &&
    lineBreakOf(current.value) === null
  )
}

function open(state: AppState, target: CellTarget): void {
  state.valueEditor = new ValueEditor(target, state.editor.options)
}

/** Edits the value under the cursor of the grid over the panels, or tells why it cannot be. */
export function editValue(state: AppState): void {
  const target = cellToEdit(state)
  if (target === null) {
    return
  }
  if (losesLineBreaks(target)) {
    const name = visible(target.column.name)
    notify(state, `${name} mixes several kinds of line breaks. Edit it in its cell.`, "warning")
    return
  }
  open(state, target)
}

/**
 * Edits the value under the cursor of the grid: over the panels when it is JSON, a text or an array
 * that its cell cannot show whole, and in its cell otherwise.
 */
export function editWhereItFits(state: AppState): void {
  const target = cellToEdit(state)
  if (target === null) {
    return
  }
  if (needsRoom(state, target) && !losesLineBreaks(target)) {
    open(state, target)
  } else {
    openCellEditor(state, target)
  }
}

/** Queues the value and closes the editor. One that is refused is explained, and the editor stays. */
export function queueEdited(state: AppState): void {
  const { valueEditor } = state
  const to = valueEditor?.confirm() ?? null
  if (valueEditor !== null && to !== null) {
    queueValue(state, valueEditor.target, to)
    state.valueEditor = null
  }
}

/** Closes the editor and leaves the value as it was. */
export function leaveValue(state: AppState): void {
  state.valueEditor = null
}
