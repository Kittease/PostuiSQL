// Editing a cell of the grid in its place. Nothing is written to the database: a value that is
// confirmed goes into the queue of changes.
import { createTextEditing, type Key } from "tui"
import {
  type Codec,
  InvalidValueError,
  type NewValue,
  type Value,
  visible,
} from "../../core/index.ts"
import { typesOf } from "../../engines/index.ts"
import { notify } from "../actions.ts"
import { mayEdit } from "../capability.ts"
import type { Grid } from "../grid/grid.ts"
import type { AppState } from "../state.ts"
import { CellSuggestions } from "./suggestions.ts"
import { type CellTarget, cellTarget, targetsOf } from "./target.ts"

/** The name of the editor in the contexts of the keymap. */
export const cellEditorComponent = "cell-editor"

/** The name of its list of suggestions, whose keys go first while it has some. */
export const cellSuggestionsComponent = "cell-suggestions"

/** What a cell can hold instead of a text that is typed. */
export type SpecialValue = "null" | "default"

/** Marks a value that cannot be queued: the message is a sentence for the user. */
export interface Refused {
  readonly kind: "refused"
  readonly message: string
}

const editing = createTextEditing()

/** The text that stands for a value while it is edited. A boolean is a word, not `t`. */
export function textOf(value: string, codec: Codec): string {
  const decoded = codec.decode(value)
  return decoded.kind === "boolean" ? String(decoded.value) : value
}

/** The value of a cell while it is typed. */
export class CellEditor {
  readonly target: CellTarget
  /** What is typed. It can hold line breaks, which are drawn as escapes. */
  text: string
  /** Where the next character goes in `text`. */
  cursor: number
  /** Set when the cell holds NULL or its default: `text` is then empty. */
  special: SpecialValue | null
  /** Why the value was refused, until it changes. */
  problem: string | null = null
  /** What can be put in the cell in place of what is typed. */
  readonly suggestions: CellSuggestions
  private readonly initialText: string
  private readonly initialSpecial: SpecialValue | null

  constructor(target: CellTarget, suggestions: CellSuggestions) {
    this.target = target
    this.suggestions = suggestions
    const { current, codec } = target
    if (current.kind === "default") {
      this.special = "default"
      this.text = ""
    } else if (current.value === null) {
      this.special = "null"
      this.text = ""
    } else {
      this.special = null
      this.text = textOf(current.value, codec)
    }
    this.cursor = this.text.length
    this.initialText = this.text
    this.initialSpecial = this.special
  }

  /** Puts NULL or the default in the cell, in place of the text. */
  setSpecial(value: SpecialValue): void {
    this.special = value
    this.text = ""
    this.cursor = 0
    this.problem = null
    this.suggestions.close()
  }

  /**
   * Puts the highlighted suggestion in the cell, in place of the text, and closes the list. Returns
   * whether there was one.
   */
  accept(): boolean {
    const { items, highlighted } = this.suggestions
    const chosen = items[highlighted]
    if (chosen === undefined) {
      return false
    }
    if (chosen.kind === "null" || chosen.kind === "default") {
      this.setSpecial(chosen.kind)
    } else {
      this.setText(chosen.text, chosen.text.length)
      this.suggestions.close()
    }
    return true
  }

  /**
   * Types a key or edits with it, as in a shell. What is typed replaces NULL and the default, and
   * erasing them leaves an empty text. Returns whether the key was of use.
   */
  type(key: Key): boolean {
    if (key.name === "paste") {
      // As it is, unlike in the other fields: this is data, and its line breaks count.
      const pasted = key.text.replace(/\r\n?/g, "\n")
      this.setText(
        this.text.slice(0, this.cursor) + pasted + this.text.slice(this.cursor),
        this.cursor + pasted.length,
      )
      return true
    }
    const edited = editing.edit({ value: this.text, cursor: this.cursor }, key)
    if (this.special !== null && (edited === null || edited.value === "")) {
      const erases = key.name === "backspace" || key.name === "delete" || isCtrl(key, "u", "w")
      if (erases) {
        this.setText("", 0)
      }
      return erases
    }
    if (edited === null) {
      return false
    }
    if (edited.value === this.text) {
      this.cursor = edited.cursor
    } else {
      this.setText(edited.value, edited.cursor)
    }
    return true
  }

  /** What to queue, or why it cannot be. */
  value(): NewValue | Refused {
    const { text, special, target } = this
    const { column, original, current, codec } = target
    if (special === this.initialSpecial && text === this.initialText) {
      // Not read again by the codec, which could write the same value in another way.
      return current
    }
    const name = visible(column.name)
    if (special === "null") {
      return column.nullable
        ? { kind: "value", value: null }
        : refused(`${name} cannot be NULL. Type a value.`)
    }
    if (special === "default") {
      return column.nullable || column.defaultValue !== null || column.identity !== null
        ? { kind: "default" }
        : refused(`${name} has no default, and cannot be NULL. Type a value.`)
    }
    return valueFromText(original, codec, text)
  }

  private setText(text: string, cursor: number): void {
    this.special = null
    this.text = text
    this.cursor = cursor
    this.problem = null
  }
}

function refused(message: string): Refused {
  return { kind: "refused", message }
}

/** The value that a text stands for: the original when it is the same, or what the codec reads. */
export function valueFromText(original: Value, codec: Codec, text: string): NewValue | Refused {
  if (original !== null && text === textOf(original, codec)) {
    return { kind: "value", value: original }
  }
  try {
    return { kind: "value", value: codec.encode(text) }
  } catch (error) {
    if (error instanceof InvalidValueError) {
      return refused(error.message)
    }
    throw error
  }
}

function isCtrl(key: Key, ...letters: readonly string[]): boolean {
  return key.ctrl && !key.alt && key.name === "char" && letters.includes(key.text)
}

/** Says why the rows cannot be edited yet: that depends on the tables, which are not known. */
export function explainNoCatalog({ session, schema }: AppState): string {
  return session.connection === null
    ? "Not connected. Press Enter on a profile to edit its rows."
    : schema.status === "failed"
      ? "The tables could not be read, so nothing can be edited. Press R in the Schema panel."
      : "The tables are still being read. Try again in a moment."
}

/** Edits a cell in its place, with what can be put in it listed below. */
export function openCellEditor(state: AppState, target: CellTarget): void {
  const { snapshot } = state.schema
  const { connection } = state.session
  if (snapshot !== null && connection !== null) {
    const suggestions = new CellSuggestions(target, snapshot, typesOf(connection))
    state.cellEditor = new CellEditor(target, suggestions)
  }
}

/** Closes the editor without queueing the value. */
export function closeCellEditor(state: AppState): void {
  state.cellEditor?.suggestions.close()
  state.cellEditor = null
}

/** The cell under the cursor of the grid. When it cannot be edited, tells why and returns null. */
export function cellToEdit(state: AppState): CellTarget | null {
  const { grid } = state
  if (grid === null) {
    return null
  }
  if (grid.isCounting) {
    notify(state, "Wait until the rows are counted.", "warning")
    return null
  }
  if (grid.newRow === null && grid.rowAt(grid.row) === undefined) {
    notify(
      state,
      grid.rowCount === 0
        ? "There is no value to edit: the result has no rows."
        : "This row is not loaded yet. Try again in a moment.",
    )
    return null
  }
  const targets = targetsOf(state, grid)
  if (targets === null) {
    notify(state, explainNoCatalog(state), "warning")
    return null
  }
  const target = cellTarget(targets, state.queue, grid, grid.column)
  if (target === null) {
    return null
  }
  if (target.kind === "locked") {
    mayEdit(state, target.reason)
    return null
  }
  return mayEdit(state) ? target : null
}

/** Edits the cell under the cursor of the grid in its place, or tells why it cannot be. */
export function editCell(state: AppState): void {
  const target = cellToEdit(state)
  if (target !== null) {
    openCellEditor(state, target)
  }
}

/** Queues the new value of a cell. The original one removes the change instead. */
export function queueValue({ queue }: AppState, target: CellTarget, to: NewValue): void {
  const { row, column, original } = target
  queue.update(row, { column: column.name, from: original, to })
}

/**
 * Queues the highlighted suggestion, or else what is typed, and closes the editor. A value that the
 * column does not take is explained under the cell, and the editor stays. Returns whether it closed.
 */
export function queueCell(state: AppState): boolean {
  const { cellEditor: editor } = state
  if (editor === null) {
    return false
  }
  editor.accept()
  const to = editor.value()
  if (to.kind === "refused") {
    // The reason goes where the list was. Rows that are still being read can replace it.
    editor.suggestions.hide()
    editor.problem = to.message
    return false
  }
  queueValue(state, editor.target, to)
  closeCellEditor(state)
  return true
}

/** The next column on the right whose value can be edited in the row of the cursor, or null. */
function nextTarget(state: AppState, grid: Grid): { index: number; target: CellTarget } | null {
  const targets = targetsOf(state, grid)
  if (targets === null) {
    return null
  }
  for (const index of grid.shownColumns) {
    if (index > grid.column) {
      const target = cellTarget(targets, state.queue, grid, index)
      if (target?.kind === "cell") {
        return { index, target }
      }
    }
  }
  return null
}

/**
 * Queues the value, then edits the next cell of the row that can be, past those that are locked or
 * hidden. After the last one, the editor closes and the cursor stays.
 */
export function queueCellAndNext(state: AppState): void {
  const { grid } = state
  if (!queueCell(state) || grid === null) {
    return
  }
  const next = nextTarget(state, grid)
  if (next !== null) {
    grid.goToColumn(next.index)
    openCellEditor(state, next.target)
  }
}

/** Closes the editor of a cell, in its place or over the panels, because its rows leave the screen, and says that the value is lost. */
export function dropCellEditor(state: AppState): void {
  if (state.cellEditor !== null || state.valueEditor !== null) {
    closeCellEditor(state)
    state.valueEditor = null
    notify(state, "The rows were replaced: the value being typed was not queued.", "warning")
  }
}
