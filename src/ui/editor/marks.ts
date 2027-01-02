// The marks of a text: places with a name that follow its lines. The rules are those of vim 9.1.
import type { Position } from "./buffer.ts"

/** A place with a name. As in vim, its column stays when its line changes: only lines move it. */
export interface Mark {
  readonly name: string
  readonly line: number
  readonly column: number
}

/** Whole lines that take the place of others. */
export interface LineChange {
  /** The number of the first one, from 0. */
  readonly first: number
  readonly removed: number
  readonly added: number
}

/** The mark of the place before the last jump, which `''` goes back to. */
export const jumpMark = "'"

/** The one before it, while a command jumps. It is a mark so that it follows the text too. */
export const earlierMark = "`"

/**
 * The marks of a text when it is opened: as in vim, `''` leads to its start before the first jump. Every
 * text has the same ones, so they take no memory.
 */
export const firstMarks: readonly Mark[] = [{ name: jumpMark, line: 0, column: 0 }]

/** Whether a mark can have that name. A backtick is another name of the one before the last jump. */
export function isMark(name: string): boolean {
  return /^[a-z'`]$/i.test(name)
}

/** Whether a mark is the only one of its name in all the buffers. */
export function isCapitalMark(name: string): boolean {
  return name >= "A" && name <= "Z"
}

/** The marks with this one at another place, or without it when it has none. */
export function withMark(
  marks: readonly Mark[],
  name: string,
  place: Position | undefined,
): readonly Mark[] {
  const others = marks.filter((mark) => mark.name !== name)
  if (place !== undefined) {
    others.push({ name, line: place.line, column: place.column })
  }
  return others
}

/**
 * The marks once lines have changed. Those of lines that are gone are gone too, apart from the capital
 * ones: as in vim, they stay at that line number.
 */
export function movedMarks(
  marks: readonly Mark[],
  { first, removed, added }: LineChange,
): readonly Mark[] {
  const moved: Mark[] = []
  for (const mark of marks) {
    const { name, line, column } = mark
    if (line < first) {
      moved.push(mark)
    } else if (line >= first + removed) {
      moved.push({ name, line: line + added - removed, column })
    } else if (isCapitalMark(name)) {
      moved.push({ name, line: first, column })
    }
  }
  return moved
}

/** The marks after an undo: as in vim, the small ones are again where they were before the change. */
export function restoredMarks(marks: readonly Mark[], before: readonly Mark[]): readonly Mark[] {
  let restored = marks
  for (const { name, line, column } of before) {
    if (name >= "a") {
      restored = withMark(restored, name, { line, column })
    }
  }
  return restored
}
