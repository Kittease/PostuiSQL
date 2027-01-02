// What `.` needs to do the last change again: its command, how much was selected, and what was typed.
import { widthOf } from "tui"
import { isBefore, type SelectionMode, type TextBuffer } from "./buffer.ts"
import { cellAt, clusterCount, clustersOf, columnAtCell } from "./graphemes.ts"
import type { CharacterFind, OperatorName } from "./motions.ts"
import { repeated } from "./operators.ts"
import type { VimCommand } from "./vim.ts"

/** How much a selection covers, which is what a repeated command takes from the cursor. */
export interface Extent {
  readonly mode: SelectionMode
  /** How many lines, in part or whole. */
  readonly lines: number
  /**
   * In one line, how many terminal cells. In several, the cell of the last character in the last one.
   * `Infinity` for a selection that follows the end of the lines.
   */
  readonly cells: number
}

/** How much is selected. `toEnd` tells that the selection follows the end of the lines, after `$`. */
export function extentOf(buffer: TextBuffer, toEnd: boolean): Extent | undefined {
  const { selection, anchor, cursor } = buffer
  if (selection === undefined || anchor === undefined) {
    return undefined
  }
  const { mode, start } = selection
  const { line, column } = isBefore(cursor, anchor) ? anchor : cursor
  const lines = line - start.line + 1
  const text = buffer.lines[line] ?? ""
  if (mode === "line" || toEnd) {
    return { mode, lines, cells: Number.POSITIVE_INFINITY }
  }
  // The line break counts as one cell.
  const isBreak = column >= clusterCount(text)
  const end = isBreak ? widthOf(text) + 1 : cellAt(text, column + 1)
  return { mode, lines, cells: end - (lines === 1 ? cellAt(text, start.column) : 1) }
}

/** Selects as much from the cursor, as far as there are lines and characters. */
export function selectExtent(buffer: TextBuffer, { mode, lines, cells }: Extent): void {
  const { line, column } = buffer.cursor
  const last = Math.min(line + lines - 1, buffer.lines.length - 1)
  buffer.select(mode, buffer.cursor)
  if (mode === "line") {
    buffer.moveTo({ line: last, column })
    return
  }
  const text = buffer.lines[last] ?? ""
  const cell = lines === 1 ? cellAt(text, column) + cells - 1 : cells
  buffer.moveTo({ line: last, column: columnAtCell(text, cell) })
}

/**
 * A part of what was typed in insert mode.
 * - `insert`: `text`, then `closing`, which closes the pairs of the text and stays after the cursor.
 * - `pass`: a closing character that was there already, which the cursor went past.
 * - `erase`: characters that were there, before and after the cursor. A line break is one.
 */
type TypedStep =
  | { readonly kind: "insert"; readonly text: string; readonly closing: string }
  | { readonly kind: "pass"; readonly character: string }
  | { readonly kind: "erase"; readonly before: number; readonly after: number }

/** The most times that what was typed is done again when it is more than a text. */
const maxTimes = 1000

/** `text` without its last character. */
function shortened(text: string): string {
  const start = text.lastIndexOf("\n") + 1
  const last = clustersOf(text.slice(start)).at(-1) ?? "\n"
  return text.slice(0, text.length - last.length)
}

/** Deletes characters on both sides of the cursor. */
function erase(buffer: TextBuffer, before: number, after: number): void {
  for (let done = 0; done < before; done++) {
    buffer.delete({ start: buffer.before(buffer.cursor), end: buffer.cursor })
  }
  for (let done = 0; done < after; done++) {
    buffer.delete({ start: buffer.cursor, end: buffer.after(buffer.cursor) })
  }
}

function typeStep(buffer: TextBuffer, step: TypedStep): void {
  switch (step.kind) {
    case "insert": {
      buffer.insert(buffer.cursor, step.text)
      const { cursor } = buffer
      buffer.insert(cursor, step.closing)
      buffer.moveTo(cursor)
      return
    }
    case "pass": {
      const end = buffer.after(buffer.cursor)
      if (buffer.textIn({ start: buffer.cursor, end }) === step.character) {
        buffer.moveTo(end)
      } else {
        buffer.insert(buffer.cursor, step.character)
      }
      return
    }
    case "erase":
      erase(buffer, step.before, step.after)
  }
}

/**
 * What was typed in insert mode since the cursor last moved. It keeps what became of the keys: typed
 * again elsewhere, a bracket is closed if it was closed here, and a name that was suggested is whole.
 */
export class TypedText {
  #steps: TypedStep[] = []

  /** Adds a text, and what is put after the cursor to close its pairs. */
  type(text: string, closing = ""): void {
    const last = this.#steps.at(-1)
    if (last?.kind === "insert") {
      this.#change({ kind: "insert", text: last.text + text, closing: closing + last.closing })
    } else {
      this.#steps.push({ kind: "insert", text, closing })
    }
  }

  /** Adds a closing character that was not inserted, since the cursor went past the same one. */
  pass(character: string): void {
    const last = this.#steps.at(-1)
    if (last?.kind === "insert" && last.closing.startsWith(character)) {
      const closing = last.closing.slice(character.length)
      this.#change({ kind: "insert", text: last.text + character, closing })
    } else {
      this.#steps.push({ kind: "pass", character })
    }
  }

  /** Adds the deletion of the character before the cursor. */
  eraseBefore(): void {
    const last = this.#steps.at(-1)
    if (last?.kind === "insert" && last.text !== "") {
      this.#change({ kind: "insert", text: shortened(last.text), closing: last.closing })
    } else if (last?.kind === "erase") {
      this.#change({ kind: "erase", before: last.before + 1, after: last.after })
    } else {
      this.#steps.push({ kind: "erase", before: 1, after: 0 })
    }
  }

  /** Adds the deletion of the character after the cursor. */
  eraseAfter(): void {
    const last = this.#steps.at(-1)
    if (last?.kind === "insert" && last.closing !== "") {
      this.#change({ kind: "insert", text: last.text, closing: last.closing.slice(1) })
    } else if (last?.kind === "erase") {
      this.#change({ kind: "erase", before: last.before, after: last.after + 1 })
    } else {
      this.#steps.push({ kind: "erase", before: 0, after: 1 })
    }
  }

  /**
   * Adds a suggestion that was accepted: `text` in place of `before` and `after`, which were around
   * the cursor. What it starts with was already there, and is not a part of what was typed.
   */
  complete(before: string, after: string, text: string): void {
    const there = clustersOf(before)
    const wanted = clustersOf(text)
    let same = 0
    while (same < there.length && there[same] === wanted[same]) {
      same++
    }
    for (let left = there.length; left > same; left--) {
      this.eraseBefore()
    }
    for (let left = clusterCount(after); left > 0; left--) {
      this.eraseAfter()
    }
    this.type(wanted.slice(same).join(""))
  }

  /** Types it all `count` times at the cursor, each time after `opening`. */
  repeat(buffer: TextBuffer, count: number, opening: string): void {
    const [first, second] = this.#steps
    const isText = first === undefined || (first.kind === "insert" && first.closing === "")
    if (isText && second === undefined) {
      const text = first?.kind === "insert" ? first.text : ""
      buffer.insert(buffer.cursor, repeated(opening + text, count))
      return
    }
    for (let done = 0; done < Math.min(count, maxTimes); done++) {
      buffer.insert(buffer.cursor, opening)
      for (const step of this.#steps) {
        typeStep(buffer, step)
      }
    }
  }

  /** Puts another step in place of the last one, or none when it does nothing. */
  #change(step: TypedStep): void {
    this.#steps.pop()
    if (step.kind !== "insert" || step.text !== "" || step.closing !== "") {
      this.#steps.push(step)
    }
  }
}

/** A command that changed the text, with all that it was given. */
export interface Change {
  readonly command: VimCommand
  /** The operator that acted on what the command covers. */
  readonly operator: OperatorName | undefined
  /** The name of the register that was asked for, as it was typed. */
  readonly register: string | undefined
  /** The one that it has when it is repeated without another. `J` lowers it to the lines there are. */
  count: number | undefined
  /** The character typed after the command, such as that of `r`. */
  readonly character: string | undefined
  /** What `f` and the like looked for, when the command is one. */
  readonly find: CharacterFind | undefined
  /** What `/` looked for, when it is the command. */
  readonly pattern: string | undefined
  /** How much was selected, in visual mode. */
  readonly extent: Extent | undefined
  /** What was typed after it, when it enters insert mode. */
  readonly typed: TypedText
}

/** The last change, which `.` repeats. Editors that share one repeat those of the others. */
export class LastChange {
  change: Change | undefined
}
