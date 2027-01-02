// The vim motions of the SQL editor: where each one leads, without moving anything. Operators
// use the same functions to know what text a motion covers.
import type { Position, TextBuffer } from "./buffer.ts"
import { clusterCount, clustersOf, columnAtCell } from "./graphemes.ts"
import { earlierMark, jumpMark } from "./marks.ts"

/** Which way `f`, `F`, `t` and `T` look, and whether they stop just before the character. */
export interface FindStyle {
  backward: boolean
  till: boolean
}

/** A character to look for in the line. */
export interface CharacterFind extends FindStyle {
  character: string
}

/** What can be done to the text that a motion covers. */
export type OperatorName = "delete" | "change" | "yank" | "format"

/** What a motion starts from, besides the text and its cursor. */
export interface MotionInput {
  /** The count typed before the motion, or undefined: `G` and `1G` differ. */
  count: number | undefined
  /** The terminal cell that vertical motions aim for; `Infinity` for the end of every line. */
  goal: number
  /** The last character looked for, by this motion or by one before. */
  find?: CharacterFind | undefined
  /** The last text searched for, by this motion or by one before. */
  pattern?: string | undefined
  /** The name of the mark to go to. */
  mark?: string | undefined
  /** The operator waiting for the motion. The word motions cover less for one. */
  operator?: OperatorName | undefined
}

/**
 * What an operator covers between the cursor and the target: up to the later of the two
 * (`exclusive`), the character there too (`inclusive`), or the whole lines of both (`line`).
 */
export type MotionSpan = "exclusive" | "inclusive" | "line"

/** Where a motion leads. */
export interface MotionTarget {
  /**
   * May be the column after the last character of a line, where normal mode cannot stay but
   * where a selection or an operator can reach.
   */
  to: Position
  span: MotionSpan
  /** The goal of the vertical motions that follow. Without it, they aim for where this one ends. */
  goal?: number
  /** Whether it went less far than asked, without an operator: as in vim, that stops a macro. */
  fails?: boolean
}

/** Finds where to go from the buffer's cursor. Undefined when the motion is not possible. */
export type Motion = (buffer: TextBuffer, input: MotionInput) => MotionTarget | undefined

function lineAt(buffer: TextBuffer, line: number): string {
  return buffer.lines[line] ?? ""
}

function lastLine(buffer: TextBuffer): number {
  return buffer.lines.length - 1
}

/** How many blanks `line` starts with. */
export function indentOf(line: string): number {
  return clusterCount(/^\s*/.exec(line)?.[0] ?? "")
}

/** The first character of `line` that is not a blank, or its last blank. */
function firstNonBlank(line: string): number {
  return Math.min(indentOf(line), Math.max(0, clusterCount(line) - 1))
}

/** `h`: characters to the left, inside the line. */
export const left: Motion = ({ cursor }, { count = 1 }) => ({
  to: { line: cursor.line, column: Math.max(0, cursor.column - count) },
  span: "exclusive",
  fails: cursor.column === 0,
})

/** `l`: characters to the right, inside the line. */
export const right: Motion = (buffer, { count = 1 }) => {
  const { line, column } = buffer.cursor
  const length = buffer.lineLength(line)
  return {
    to: { line, column: Math.min(length, column + count) },
    span: "exclusive",
    // Only a selection goes past the last character.
    fails: column >= (buffer.anchor === undefined ? length - 1 : length),
  }
}

function vertical(buffer: TextBuffer, line: number, goal: number): MotionTarget | undefined {
  const reached = Math.max(0, Math.min(line, lastLine(buffer)))
  if (reached === buffer.cursor.line) {
    return undefined
  }
  const column = columnAtCell(lineAt(buffer, reached), goal)
  return { to: { line: reached, column }, span: "line", goal }
}

/** `j`: lines down, as far as there are lines. */
export const down: Motion = (buffer, { count = 1, goal }) =>
  vertical(buffer, buffer.cursor.line + count, goal)

/** `k`: lines up, as far as there are lines. */
export const up: Motion = (buffer, { count = 1, goal }) =>
  vertical(buffer, buffer.cursor.line - count, goal)

/** `0`: the first column. */
export const lineStart: Motion = ({ cursor }) => ({
  to: { line: cursor.line, column: 0 },
  span: "exclusive",
})

/** `^`: the first character that is not a blank. */
export const lineText: Motion = (buffer) => {
  const { line } = buffer.cursor
  return { to: { line, column: firstNonBlank(lineAt(buffer, line)) }, span: "exclusive" }
}

/** `$`: the end of the line; with a count, of the line that many lines down, less one. */
export const lineEnd: Motion = (buffer, { count = 1 }) => {
  if (count > 1 && buffer.cursor.line === lastLine(buffer)) {
    // As in vim, which goes nowhere without a line below.
    return undefined
  }
  const line = Math.min(buffer.cursor.line + count - 1, lastLine(buffer))
  return {
    to: { line, column: buffer.lineLength(line) },
    span: "inclusive",
    goal: Number.POSITIVE_INFINITY,
  }
}

function toLine(buffer: TextBuffer, wanted: number): MotionTarget {
  const line = Math.max(0, Math.min(wanted, lastLine(buffer)))
  return { to: { line, column: firstNonBlank(lineAt(buffer, line)) }, span: "line" }
}

/** `gg`: the first line, or the line whose number is the count. */
export const top: Motion = (buffer, { count = 1 }) => toLine(buffer, count - 1)

/** `G`: the last line, or the line whose number is the count. */
export const bottom: Motion = (buffer, { count }) =>
  toLine(buffer, count === undefined ? lastLine(buffer) : count - 1)

/**
 * The place of a mark, which is on a character unless text is selected. `'` and the backtick name that
 * of the last jump, which the one being done has moved aside. As in vim, there is none for a capital
 * mark whose line was at the end and is gone.
 */
function markedPlace(buffer: TextBuffer, name = ""): Position | undefined {
  const mark = buffer.mark(name === jumpMark ? earlierMark : name)
  if (mark === undefined || mark.line > lastLine(buffer)) {
    return undefined
  }
  const { line, column } = mark
  const end = buffer.lineLength(line) - (buffer.anchor === undefined ? 1 : 0)
  return { line, column: Math.max(0, Math.min(column, end)) }
}

/** `'`: the line of a mark. */
export const markLine: Motion = (buffer, { mark }) => {
  const place = markedPlace(buffer, mark)
  return place === undefined ? undefined : toLine(buffer, place.line)
}

/** The backtick: the exact place of a mark. */
export const markPlace: Motion = (buffer, { mark }) => {
  const to = markedPlace(buffer, mark)
  return to === undefined ? undefined : { to, span: "exclusive" }
}

/** What a character is to the word motions. A word is a run of characters of one kind. */
export type CharacterKind = "blank" | "word" | "symbol"

function kindOf(character: string): CharacterKind {
  if (/^\s/.test(character)) {
    return "blank"
  }
  // Like PostgreSQL, every character outside ASCII may be part of a name.
  return /^[\w\u0080-\uffff]/.test(character) ? "word" : "symbol"
}

/**
 * Gives the kinds of the characters of a line. It keeps the last line read: words share lines.
 *
 * @param isBig whether only blanks separate words: none of the characters is then a symbol.
 */
export function kindReader(
  buffer: TextBuffer,
  isBig = false,
): (line: number) => readonly CharacterKind[] {
  let read = -1
  let kinds: readonly CharacterKind[] = []
  return (line) => {
    if (line !== read) {
      read = line
      kinds = clustersOf(lineAt(buffer, line)).map((character) => {
        const kind = kindOf(character)
        return isBig && kind === "symbol" ? "word" : kind
      })
    }
    return kinds
  }
}

/** One step of a word motion. */
type WordStep = (
  from: Position,
  kindsAt: (line: number) => readonly CharacterKind[],
  last: number,
) => Position

/** Repeats a step `count` times, or until it leads nowhere. */
function repeat(
  buffer: TextBuffer,
  count: number,
  step: WordStep,
  from: Position = buffer.cursor,
): Position {
  const kindsAt = kindReader(buffer)
  let position = from
  for (let done = 0; done < count; done++) {
    const next = step(position, kindsAt, lastLine(buffer))
    if (next.line === position.line && next.column === position.column) {
      break
    }
    position = next
  }
  return position
}

const nextWord: WordStep = (from, kindsAt, last) => {
  let { line, column } = from
  let kinds = kindsAt(line)
  const kind = kinds[column]
  while (column < kinds.length && kinds[column] === kind) {
    column++
  }
  for (;;) {
    while (kinds[column] === "blank") {
      column++
    }
    if (column < kinds.length || line === last) {
      return { line, column }
    }
    line++
    column = 0
    kinds = kindsAt(line)
    if (kinds.length === 0) {
      return { line, column }
    }
  }
}

const previousWord: WordStep = (from, kindsAt) => {
  let line = from.line
  let column = from.column - 1
  let kinds = kindsAt(line)
  for (;;) {
    while (kinds[column] === "blank") {
      column--
    }
    if (column >= 0) {
      break
    }
    if (line === 0) {
      return { line, column: 0 }
    }
    line--
    kinds = kindsAt(line)
    if (kinds.length === 0) {
      return { line, column: 0 }
    }
    column = kinds.length - 1
  }
  while (column > 0 && kinds[column - 1] === kinds[column]) {
    column--
  }
  return { line, column }
}

const endOfWord: WordStep = (from, kindsAt, last) => {
  let line = from.line
  let column = from.column + 1
  let kinds = kindsAt(line)
  for (;;) {
    while (kinds[column] === "blank") {
      column++
    }
    if (column < kinds.length) {
      break
    }
    if (line === last) {
      return { line, column: kinds.length }
    }
    line++
    column = 0
    kinds = kindsAt(line)
  }
  while (column + 1 < kinds.length && kinds[column + 1] === kinds[column]) {
    column++
  }
  return { line, column }
}

/** The last word an operator covers: the text up to the next word, but not past the line. */
const restOfWord: WordStep = (from, kindsAt, last) => {
  const { length } = kindsAt(from.line)
  if (length === 0 && from.line < last) {
    return { line: from.line + 1, column: 0 }
  }
  const next = nextWord(from, kindsAt, last)
  return next.line === from.line ? next : { line: from.line, column: length }
}

/** The last character of the word under the cursor, which may be the cursor. */
const endOfThisWord: WordStep = ({ line, column }, kindsAt) => {
  const kinds = kindsAt(line)
  let end = column
  while (end + 1 < kinds.length && kinds[end + 1] === kinds[column]) {
    end++
  }
  return { line, column: end }
}

/**
 * Whether one of `count` times `w` has nowhere to go. As in vim, that is when it starts on the last
 * character of the text, and not when the last word is the one that it goes past.
 */
function failsForward(buffer: TextBuffer, count: number): boolean {
  const last = lastLine(buffer)
  const length = buffer.lineLength(last)
  const kindsAt = kindReader(buffer)
  let position = buffer.cursor
  for (let done = 0; done < count; done++) {
    const { line, column } = position
    if (line === last && column >= length - 1) {
      return done === 0 || column === length - 1 || length === 0
    }
    position = nextWord(position, kindsAt, last)
  }
  return false
}

/**
 * `w`: the start of the next word. An empty line is a word. As in vim, an operator leaves the
 * line break after the last word, and `cw` on a word leaves the blanks after it too.
 */
export const wordForward: Motion = (buffer, { count = 1, operator }) => {
  if (operator === undefined) {
    const to = repeat(buffer, count, nextWord)
    // Only in the last line can it have gone less far than asked.
    const fails = to.line === lastLine(buffer) && failsForward(buffer, count)
    return { to, span: "exclusive", fails }
  }
  const { line, column } = buffer.cursor
  const kind = kindReader(buffer)(line)[column]
  if (operator === "change" && kind !== undefined && kind !== "blank") {
    const end = repeat(buffer, 1, endOfThisWord)
    return { to: repeat(buffer, count - 1, endOfWord, end), span: "inclusive" }
  }
  const lastWord = repeat(buffer, count - 1, nextWord)
  return { to: repeat(buffer, 1, restOfWord, lastWord), span: "exclusive" }
}

/**
 * `b`: the start of the word, or of the one before. An empty line is a word. Not possible from
 * the start of the text.
 */
export const wordBackward: Motion = (buffer, { count = 1 }) => {
  const { line, column } = buffer.cursor
  if (line === 0 && column === 0) {
    return undefined
  }
  return { to: repeat(buffer, count, previousWord), span: "exclusive" }
}

/** `e`: the end of the word, or of the next one. */
export const wordEnd: Motion = (buffer, { count = 1 }) => {
  const to = repeat(buffer, count, endOfWord)
  const last = lastLine(buffer)
  const fails = to.line === last && to.column === buffer.lineLength(last)
  return { to, span: "inclusive", fails }
}

/**
 * The empty line that ends the block around `line`, going by `step`, or the first or last line of
 * the text. Undefined when a count asks for more blocks than there are, as in vim.
 */
function blockEdge(
  buffer: TextBuffer,
  line: number,
  count: number,
  step: 1 | -1,
): number | undefined {
  const edge = step === 1 ? lastLine(buffer) : 0
  let reached = line
  for (let blocks = count; blocks > 0; blocks--) {
    let inBlock = false
    while (!inBlock || lineAt(buffer, reached) !== "") {
      inBlock ||= lineAt(buffer, reached) !== ""
      if (reached === edge) {
        return blocks === 1 ? edge : undefined
      }
      reached += step
    }
  }
  return reached
}

/** `}`: the empty line after the block of lines, or the end of the text. */
export const blockForward: Motion = (buffer, { count = 1 }) => {
  const line = blockEdge(buffer, buffer.cursor.line, count, 1)
  if (line === undefined) {
    return undefined
  }
  const length = buffer.lineLength(line)
  if (line < lastLine(buffer) || length === 0) {
    return { to: { line, column: 0 }, span: "exclusive" }
  }
  return { to: { line, column: length - 1 }, span: "inclusive" }
}

/** `{`: the empty line before the block of lines, or the start of the text. */
export const blockBackward: Motion = (buffer, { count = 1 }) => {
  const line = blockEdge(buffer, buffer.cursor.line, count, -1)
  if (line === undefined) {
    return undefined
  }
  return { to: { line, column: 0 }, span: "exclusive" }
}
