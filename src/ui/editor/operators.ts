// What the vim operators act on, and the edits that follow vim's rules for whole lines.
import { ordered, type Position, type Selection, type TextBuffer } from "./buffer.ts"
import { clusterCount, clustersOf } from "./graphemes.ts"
import { indentOf, type MotionTarget, type OperatorName } from "./motions.ts"
import type { RegisterText } from "./registers.ts"

/** The text an operator acts on. In `line` mode, the break after the last line is left out. */
export type Covered = Selection & {
  /** Where the cursor goes before the operator runs, and where undo brings it back. */
  readonly from: Position
}

/** The lines from `first` to `last`. */
export function coveredLines(
  buffer: TextBuffer,
  first: number,
  last: number,
  from: Position,
): Covered {
  return {
    mode: "line",
    start: { line: first, column: 0 },
    end: { line: last, column: buffer.lineLength(last) },
    from,
  }
}

/**
 * What `operator` covers between two ends: the cursor and the target of a motion, or those of a text
 * object. The rules are vim's (`:help exclusive-linewise` and `:help d-special`), which turn some
 * motions into whole lines.
 */
export function coveredBetween(
  buffer: TextBuffer,
  from: Position,
  { to, span }: MotionTarget,
  operator: OperatorName,
): Covered {
  const { start, end } = ordered({ start: from, end: to })
  if (span === "line" || operator === "format") {
    return coveredLines(buffer, start.line, end.line, start)
  }
  const inIndent = start.column <= indentOf(buffer.lines[start.line] ?? "")
  let last = end
  if (span === "inclusive") {
    last = buffer.clamp({ line: end.line, column: end.column + 1 })
  } else if (end.column === 0 && end.line > start.line) {
    // The motion stopped at the start of a line: the line break before it is not covered.
    const line = end.line - 1
    if (inIndent) {
      return coveredLines(buffer, start.line, line, start)
    }
    last = { line, column: buffer.lineLength(line) }
  }
  if (operator === "delete" && last.line > start.line && inIndent) {
    const rest = buffer.textIn({
      start: last,
      end: { line: last.line, column: buffer.lineLength(last.line) },
    })
    if (rest.trim() === "") {
      return coveredLines(buffer, start.line, last.line, start)
    }
  }
  return { mode: "character", start, end: last, from: start }
}

/** What an operator covers in visual mode, or undefined when nothing is selected. */
export function coveredBySelection(buffer: TextBuffer): Covered | undefined {
  const { selection, cursor } = buffer
  if (selection === undefined) {
    return undefined
  }
  const { mode, start, end } = selection
  // As in vim, lines selected upwards leave the cursor in its column.
  const upwards = mode === "line" && cursor.line < end.line
  const from = upwards ? cursor : start
  return { mode, start, end, from }
}

/** Deletes what is covered, with the line break of whole lines. */
export function deleteCovered(buffer: TextBuffer, { mode, start, end }: Covered): void {
  if (mode === "character") {
    buffer.delete({ start, end })
  } else if (end.line + 1 < buffer.lines.length) {
    buffer.delete({ start, end: { line: end.line + 1, column: 0 } }, start.line)
  } else if (start.line > 0) {
    const line = start.line - 1
    buffer.delete({ start: { line, column: buffer.lineLength(line) }, end }, start.line)
  } else {
    buffer.delete({ start, end }, 0, 1)
  }
}

/** `text` with its capitals as small letters, and its small letters as capitals. */
export function swapCase(text: string): string {
  return clustersOf(text)
    .map((character) => {
      // The German sharp s has a capital, where JavaScript gives two letters.
      const upper = character === "\u00df" ? "\u1e9e" : character.toUpperCase()
      if (upper === character) {
        return character.toLowerCase()
      }
      // Some have no capital of their own, and would become several letters.
      return clusterCount(upper) === 1 ? upper : character
    })
    .join("")
}

/** Lines that were made one. */
interface JoinedLines {
  readonly text: string
  /** The column where the last one was added. */
  readonly column: number
  /** Where a column of one of the lines is now, for the marks. */
  readonly columnOf: (line: number, column: number) => number
}

/**
 * Makes one line of several, as `J` does: without the indents, and with a space between two lines,
 * but not before a `)` nor after a blank.
 */
export function joined(lines: readonly string[]): JoinedLines {
  let last = lines[0] ?? ""
  const parts = [last]
  let isEmpty = last === ""
  for (const line of lines.slice(1)) {
    const text = line.replace(/^[ \t]+/, "")
    const isSpaced = text !== "" && !text.startsWith(")") && !isEmpty && !/[ \t]$/.test(last)
    parts.push(isSpaced ? ` ${text}` : text)
    isEmpty &&= text === ""
    last = text
  }
  const startOf = (index: number) => clusterCount(parts.slice(0, index).join(""))
  return {
    text: parts.join(""),
    column: startOf(parts.length - 1),
    columnOf: (line, column) => {
      // What the line lost of its indent, or less than nothing when it only got a space.
      const cut = clusterCount(lines[line] ?? "") - clusterCount(parts[line] ?? "")
      return startOf(line) + Math.max(0, column - cut)
    },
  }
}

/** The most text that one command may add, so that a mistyped count cannot exhaust the memory. */
const maxPutLength = 10_000_000

/** `text` as many times as `count`, or as the memory has room for. */
export function repeated(text: string, count: number): string {
  const most = Math.max(1, Math.floor(maxPutLength / Math.max(1, text.length)))
  return text.repeat(Math.min(count, most))
}

/**
 * Puts the text of a register `count` times after or before the cursor: lines below or above
 * its line, characters inside it. Returns where the cursor goes.
 */
export function put(
  buffer: TextBuffer,
  { text, mode }: RegisterText,
  side: "after" | "before",
  count: number,
): Position {
  const { line, column } = buffer.cursor
  if (mode === "line") {
    const first = side === "after" ? line + 1 : line
    if (side === "after") {
      buffer.insert({ line, column: buffer.lineLength(line) }, repeated(`\n${text}`, count), first)
    } else {
      buffer.insert({ line, column: 0 }, repeated(`${text}\n`, count), first)
    }
    return { line: first, column: indentOf(buffer.lines[first] ?? "") }
  }
  const at = buffer.clamp({ line, column: side === "after" ? column + 1 : column })
  buffer.insert(at, repeated(text, count))
  // As in vim, the cursor goes to the last character put, or to the first of several lines.
  return text.includes("\n") ? at : { line, column: buffer.cursor.column - 1 }
}
