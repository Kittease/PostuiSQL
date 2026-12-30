// The line being typed after `:`: its text, the commands it recalls and the names it completes.
import { createTextEditing, type Key } from "tui"
import { wrapIndex } from "../actions.ts"
import { clustersOf } from "../editor/graphemes.ts"
import type { CommandLineState, TypedLine } from "./command-line.state.ts"
import type { Commands } from "./registry.ts"

/**
 * Opens an empty line.
 *
 * @param commands the only ones that can be typed, for what is over the panels. Null for those of the
 * app.
 */
export function openLine(state: CommandLineState, commands: Commands | null = null): void {
  const recalled = state.history.length
  state.typed = { text: "", cursor: 0, completion: null, recalled, draft: "", commands }
}

/** Closes the line and forgets what was typed. */
export function closeLine(state: CommandLineState): void {
  state.typed = null
}

/** Closes the line and returns it. It goes in the history, except when it repeats the last one. */
export function takeLine(state: CommandLineState): string {
  const text = state.typed?.text.trim() ?? ""
  state.typed = null
  if (text !== "" && text !== state.history.at(-1)) {
    state.history = [...state.history, text]
  }
  return text
}

function replaceText(line: TypedLine, text: string): void {
  line.text = text
  line.cursor = text.length
}

const editing = createTextEditing()

/**
 * Types a key or edits with it, as in a shell: arrows, Home, End, `Ctrl+w`, `Ctrl+u`. A paste goes
 * in as one line. Returns whether the key was of use.
 */
export function editLine(line: TypedLine, key: Key): boolean {
  const edited = editing.edit({ value: line.text, cursor: line.cursor }, key)
  if (edited === null) {
    return false
  }
  line.text = edited.value
  line.cursor = edited.cursor
  line.completion = null
  return true
}

/** Erases the character before the cursor. Closes the line when it is empty. */
export function eraseInLine(state: CommandLineState): void {
  const line = state.typed
  if (line === null) {
    return
  }
  if (line.text === "") {
    closeLine(state)
    return
  }
  const before = clustersOf(line.text.slice(0, line.cursor)).slice(0, -1).join("")
  line.text = before + line.text.slice(line.cursor)
  line.cursor = before.length
  line.completion = null
}

/**
 * Shows the command run that many times before (negative) or after the one shown. After the last
 * one, what was being typed is back.
 */
export function recallLine(state: CommandLineState, step: number): void {
  const { typed, history } = state
  if (typed === null) {
    return
  }
  const index = Math.max(0, Math.min(typed.recalled + step, history.length))
  if (index === typed.recalled) {
    return
  }
  if (typed.recalled === history.length) {
    typed.draft = typed.text
  }
  typed.recalled = index
  typed.completion = null
  replaceText(typed, index < history.length ? (history[index] ?? "") : typed.draft)
}

/**
 * Completes the name of the command, then goes through the other names that start with what was
 * typed, around both ends. Does nothing once a space follows the name.
 */
export function completeLine(line: TypedLine, commands: Commands, step: number): void {
  const typed = line.text
  const names = line.completion?.names ?? (/\s/.test(typed) ? [] : commands.matching(typed))
  if (names.length === 0) {
    return
  }
  let index = line.completion?.index ?? (step > 0 ? -1 : names.length)
  index = wrapIndex(index + step, names.length)
  if (line.completion === null && names.length > 1 && names[index] === typed) {
    // The first Tab after `q` must do something: `q` itself is already there.
    index = wrapIndex(index + step, names.length)
  }
  line.completion = { names, index }
  replaceText(line, names[index] ?? typed)
}
