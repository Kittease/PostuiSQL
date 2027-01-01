// The motions that look for something: a character in the line (`f`, `t`, `;`) or some text in
// the whole buffer (`/`, `n`). What is looked for comes from `MotionInput`; `Vim` remembers it.
import type { Position, Range, TextBuffer } from "./buffer.ts"
import { clustersOf } from "./graphemes.ts"
import type { CharacterFind, Motion, MotionTarget } from "./motions.ts"

/** Goes to the `count`th match in the cursor's line, `distance` characters away or further. */
function findFrom(
  buffer: TextBuffer,
  { character, backward, till }: CharacterFind,
  count: number,
  distance: number,
): MotionTarget | undefined {
  const { line, column } = buffer.cursor
  const clusters = clustersOf(buffer.lines[line] ?? "")
  const step = backward ? -1 : 1
  let missing = count
  for (let at = column + step * distance; at >= 0 && at < clusters.length; at += step) {
    if (clusters[at] === character) {
      missing--
    }
    if (missing === 0) {
      const to = { line, column: till ? at - step : at }
      return { to, span: backward ? "exclusive" : "inclusive" }
    }
  }
  return undefined
}

/** As in vim, repeating `t` starts one character further, or it would never leave its place. */
function repeatFrom(buffer: TextBuffer, find: CharacterFind, count: number) {
  return findFrom(buffer, find, count, find.till && count === 1 ? 2 : 1)
}

/** `f`, `F`, `t` and `T`: a character of the line. Undefined when there are fewer than the count. */
export const findCharacter: Motion = (buffer, { count = 1, find }) =>
  find && findFrom(buffer, find, count, 1)

/** `;`: the last find again. */
export const repeatFind: Motion = (buffer, { count = 1, find }) =>
  find && repeatFrom(buffer, find, count)

/** `,`: the last find again, the other way. */
export const reverseFind: Motion = (buffer, { count = 1, find }) =>
  find && repeatFrom(buffer, { ...find, backward: !find.backward }, count)

/**
 * Where `pattern` is in one line, from left to right and without overlaps. The pattern is plain
 * text. Its case matters only when it has a capital letter.
 */
export function matchesInLine(buffer: TextBuffer, line: number, pattern: string): Range[] {
  const anyCase = pattern === pattern.toLowerCase()
  const fold = (text: string) => (anyCase ? text.toLowerCase() : text)
  const text = buffer.lines[line] ?? ""
  // Most lines stop here, before the slower split into characters.
  if (pattern === "" || !fold(text).includes(pattern)) {
    return []
  }
  const clusters = clustersOf(text).map(fold)
  const wanted = clustersOf(pattern)
  const matches: Range[] = []
  let column = 0
  while (column + wanted.length <= clusters.length) {
    const start = column
    if (wanted.every((cluster, index) => cluster === clusters[start + index])) {
      column += wanted.length
      matches.push({ start: { line, column: start }, end: { line, column } })
    } else {
      column++
    }
  }
  return matches
}

/** Goes `count` matches forward, or back when it is negative, around the ends of the text. */
function search(
  buffer: TextBuffer,
  pattern: string | undefined,
  count: number,
): MotionTarget | undefined {
  if (pattern === undefined) {
    return undefined
  }
  const { cursor } = buffer
  const starts: Position[] = []
  // How many matches start before the cursor, and how many before it or on it.
  let before = 0
  let reached = 0
  for (let line = 0; line < buffer.lines.length; line++) {
    for (const { start } of matchesInLine(buffer, line, pattern)) {
      starts.push(start)
      const offset = line - cursor.line || start.column - cursor.column
      before += offset < 0 ? 1 : 0
      reached += offset <= 0 ? 1 : 0
    }
  }
  if (starts.length === 0) {
    return undefined
  }
  const index = count > 0 ? reached + count - 1 : before + count
  // The remainder is negative before the first match: `at` counts those from the end.
  const to = starts.at(index % starts.length)
  return to === undefined ? undefined : { to, span: "exclusive" }
}

/** `n`, and `/` once its pattern is typed: the next match. Undefined when there is none. */
export const searchForward: Motion = (buffer, { count = 1, pattern }) =>
  search(buffer, pattern, count)

/** `N`: the match before. Undefined when there is none. */
export const searchBackward: Motion = (buffer, { count = 1, pattern }) =>
  search(buffer, pattern, -count)
