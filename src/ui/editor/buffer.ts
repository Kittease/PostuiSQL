// The text of the SQL editor: lines, cursor, selection and undo. It knows nothing about keys or
// drawing.
import { clusterCount, columnAt, indexAt } from "./graphemes.ts"
import {
  firstMarks,
  isCapitalMark,
  type LineChange,
  type Mark,
  movedMarks,
  restoredMarks,
  withMark,
} from "./marks.ts"

/**
 * A place in the text. Both numbers start at 0, and `column` counts grapheme clusters: `é`, `漢`
 * and `👩‍💻` are one column each, however many bytes or terminal cells they take. The column after
 * the last character of a line is valid.
 */
export type Position = { readonly line: number; readonly column: number }

/** The text from `start` up to, and not including, `end`. */
export type Range = { readonly start: Position; readonly end: Position }

/** `character` selects from one character to another; `line` selects whole lines. */
export type SelectionMode = "character" | "line"

/** The selected text, in reading order. */
export type Selection = Range & { readonly mode: SelectionMode }

/**
 * A place in the text as an index in the line's string. Edits are recorded with these: a column
 * can change meaning when a combining mark joins the character before it, an index cannot.
 */
type Point = { readonly line: number; readonly index: number }

/** One replacement, with what it takes to reverse it. */
type Edit = {
  readonly start: Point
  readonly removed: string
  readonly inserted: string
  /** Where `inserted` ends. */
  readonly end: Point
  /** Set when it only adds or removes whole lines. */
  readonly lines: LineChange | undefined
}

/** What one undo reverses. */
type Step = {
  readonly edits: Edit[]
  readonly before: Position
  readonly after: Position
  /** The marks there were on the other side of the step. */
  readonly marks: readonly Mark[]
}

function comparePositions(a: Position, b: Position): number {
  return a.line - b.line || a.column - b.column
}

/** Whether `a` is before `b` in the text. */
export function isBefore(a: Position, b: Position): boolean {
  return comparePositions(a, b) < 0
}

/** Whether two positions are the same place. */
export function isSamePosition(a: Position, b: Position): boolean {
  return comparePositions(a, b) === 0
}

/** `text` with every line break as `\n`. */
function normalize(text: string): string {
  return text.replace(/\r\n?/g, "\n")
}

/** `range` with its ends in reading order. */
export function ordered({ start, end }: Range): Range {
  return comparePositions(start, end) <= 0 ? { start, end } : { start: end, end: start }
}

/** Where `text` ends once it is inserted at `start`. */
function endOf(start: Point, text: string): Point {
  const lastBreak = text.lastIndexOf("\n")
  if (lastBreak < 0) {
    return { line: start.line, index: start.index + text.length }
  }
  return {
    line: start.line + text.split("\n").length - 1,
    index: text.length - lastBreak - 1,
  }
}

/**
 * Editable text with a cursor, a selection, undo and redo.
 *
 * Positions out of the text are moved to the nearest valid one. Line breaks are always `\n`: a
 * `\r\n` or a lone `\r` is converted on the way in. Offsets are UTF-16 indexes in `text`, the
 * same as `string.slice` takes.
 */
export class TextBuffer {
  #lines: readonly string[]
  #cursor: Position = { line: 0, column: 0 }
  #anchor: Position | undefined
  #mode: SelectionMode = "character"
  #undo: Step[] = []
  #redo: Step[] = []
  #groupDepth = 0
  #groupStart: Position = { line: 0, column: 0 }
  #groupEdits: Edit[] = []
  #groupMarks: readonly Mark[] = firstMarks
  #marks: readonly Mark[] = firstMarks

  constructor(text = "") {
    this.#lines = normalize(text).split("\n")
  }

  /** The lines without their breaks; at least one. An edit makes a new array. */
  get lines(): readonly string[] {
    return this.#lines
  }

  /** The whole text. */
  get text(): string {
    return this.#lines.join("\n")
  }

  /** The position after the last character. */
  get end(): Position {
    const line = this.#lines.length - 1
    return { line, column: this.lineLength(line) }
  }

  /** How many columns `line` holds; 0 for a line that does not exist. */
  lineLength(line: number): number {
    return clusterCount(this.#line(line))
  }

  /** Where the cursor is. */
  get cursor(): Position {
    return this.#cursor
  }

  /** Moves the cursor. The selection, if there is one, follows it. */
  moveTo(position: Position): void {
    this.#cursor = this.clamp(position)
  }

  /** The nearest position that exists in the text. */
  clamp(position: Position): Position {
    if (position.line < 0) {
      return { line: 0, column: 0 }
    }
    if (position.line >= this.#lines.length) {
      return this.end
    }
    const column = Math.max(0, Math.min(position.column, this.lineLength(position.line)))
    return { line: position.line, column }
  }

  /** The place one character before `position`. At the start of a line, a line break is one. */
  before({ line, column }: Position): Position {
    return column > 0 || line === 0
      ? { line, column: Math.max(0, column - 1) }
      : { line: line - 1, column: this.lineLength(line - 1) }
  }

  /** The place one character after `position`. At the end of a line, a line break is one. */
  after({ line, column }: Position): Position {
    return column < this.lineLength(line) || line >= this.#lines.length - 1
      ? this.clamp({ line, column: column + 1 })
      : { line: line + 1, column: 0 }
  }

  /** Where the selection started, which may be after the cursor. Undefined without a selection. */
  get anchor(): Position | undefined {
    return this.#anchor
  }

  /**
   * Starts a selection at the cursor. When there is one already, it only changes the mode, so
   * going from characters to lines keeps the place where the selection started, unless it is given
   * another one.
   */
  select(mode: SelectionMode, anchor: Position = this.#anchor ?? this.#cursor): void {
    this.#anchor = this.clamp(anchor)
    this.#mode = mode
  }

  /** Drops the selection. The text and the cursor stay. */
  clearSelection(): void {
    this.#anchor = undefined
  }

  /**
   * What is selected between the place where the selection started and the cursor, as vim counts
   * it: the character under the later of the two is included, and past the end of a line that
   * is its line break. A `line` selection leaves out the break after its last line.
   */
  get selection(): Selection | undefined {
    if (this.#anchor === undefined) {
      return undefined
    }
    const { start, end } = ordered({ start: this.#anchor, end: this.#cursor })
    if (this.#mode === "line") {
      return {
        mode: "line",
        start: { line: start.line, column: 0 },
        end: { line: end.line, column: this.lineLength(end.line) },
      }
    }
    if (end.column < this.lineLength(end.line)) {
      return { mode: "character", start, end: { line: end.line, column: end.column + 1 } }
    }
    return { mode: "character", start, end: this.clamp({ line: end.line + 1, column: 0 }) }
  }

  /** The marks, in no order. */
  get marks(): readonly Mark[] {
    return this.#marks
  }

  /** The place of a mark. Its line can be past the end when it is a capital one, and its column too. */
  mark(name: string): Mark | undefined {
    return this.#marks.find((mark) => mark.name === name)
  }

  /** Puts a mark at a place, or removes it without one. */
  setMark(name: string, place: Position | undefined): void {
    this.#marks = withMark(this.#marks, name, place)
  }

  /** Gives a mark another name, in place of the one that had it, which goes even when there is none. */
  renameMark(from: string, to: string): void {
    const mark = this.mark(from)
    this.setMark(from, undefined)
    this.setMark(to, mark === undefined ? undefined : { line: mark.line, column: mark.column })
  }

  /** The text in `range`. */
  textIn(range: Range): string {
    const { start, end } = this.#points(range)
    return this.#slice(start, end)
  }

  /** Inserts `text` and puts the cursor after it. `firstLine` is that of `replace`. */
  insert(position: Position, text: string, firstLine?: number): void {
    this.replace({ start: position, end: position }, text, firstLine)
  }

  /** Deletes `range`, puts the cursor where it was and returns the deleted text. */
  delete(range: Range, firstLine?: number, rest?: number): string {
    return this.replace(range, "", firstLine, rest)
  }

  /**
   * Puts `text` in place of `range`, with the cursor after it, and returns the text it replaced.
   * The selection is dropped. Replacing text with itself is not an edit: undo skips it.
   *
   * @param firstLine the first line that is added or removed, when that is all the edit does. The marks
   *   of a line that is removed go with it, and those of a line that only loses its end do not.
   * @param rest 1 when an empty line is left in place of the whole text.
   */
  replace(range: Range, text: string, firstLine?: number, rest = 0): string {
    const inserted = normalize(text)
    const { start, end } = this.#points(range)
    const removed = this.#slice(start, end)
    const before = this.#cursor
    const insertedEnd = endOf(start, inserted)
    const lines: LineChange | undefined =
      firstLine === undefined
        ? undefined
        : {
            first: firstLine,
            removed: end.line - start.line + rest,
            added: insertedEnd.line - start.line + rest,
          }
    const marks = this.#marks
    if (removed !== inserted) {
      this.#splice(start, end, inserted)
      this.#moveMarks(start, end.line, insertedEnd.line, lines)
    }
    this.#cursor = this.#positionAfter(insertedEnd)
    this.clearSelection()
    if (removed !== inserted) {
      this.#record({ start, removed, inserted, end: insertedEnd, lines }, before, marks)
    }
    return removed
  }

  /**
   * Makes every edit until the matching `endGroup` one undo step. Undo brings the cursor back to
   * where it is now, so call this before moving it to where the edit starts. A group inside
   * another belongs to the outer one.
   */
  beginGroup(): void {
    if (this.#groupDepth === 0) {
      this.#groupStart = this.#cursor
    }
    this.#groupDepth++
  }

  /** Ends the group. Redo brings the cursor back to where it is now. */
  endGroup(): void {
    if (this.#groupDepth === 0) {
      return
    }
    this.#groupDepth--
    if (this.#groupDepth === 0 && this.#groupEdits.length > 0) {
      this.#undo.push({
        edits: this.#groupEdits,
        before: this.#groupStart,
        after: this.#cursor,
        marks: this.#groupMarks,
      })
      this.#groupEdits = []
    }
  }

  /**
   * Reverses the last step, and ends the group first if one is open. Returns false when there is
   * nothing to undo.
   */
  undo(): boolean {
    this.#closeGroups()
    const step = this.#undo.pop()
    if (step === undefined) {
      return false
    }
    const marks = this.#marks
    for (const edit of step.edits.toReversed()) {
      this.#splice(edit.start, edit.end, edit.removed)
      this.#reverseMarks(edit, true)
    }
    this.#redo.push({ edits: step.edits, before: step.before, after: step.after, marks })
    this.#marks = restoredMarks(this.#marks, step.marks)
    this.#restoreCursor(step.before)
    return true
  }

  /** Applies the last undone step again. Returns false when there is nothing to redo. */
  redo(): boolean {
    this.#closeGroups()
    const step = this.#redo.pop()
    if (step === undefined) {
      return false
    }
    const marks = this.#marks
    for (const edit of step.edits) {
      this.#splice(edit.start, endOf(edit.start, edit.removed), edit.inserted)
      this.#reverseMarks(edit, false)
    }
    this.#undo.push({ edits: step.edits, before: step.before, after: step.after, marks })
    this.#marks = restoredMarks(this.#marks, step.marks)
    this.#restoreCursor(step.after)
    return true
  }

  /** The offset of `position` in `text`. */
  offsetAt(position: Position): number {
    const point = this.#point(position)
    let offset = point.index
    for (let line = 0; line < point.line; line++) {
      offset += this.#line(line).length + 1
    }
    return offset
  }

  /** The position of the character that contains `offset`. */
  positionAt(offset: number): Position {
    let rest = Math.max(0, offset)
    for (let line = 0; line < this.#lines.length; line++) {
      const text = this.#line(line)
      if (rest <= text.length) {
        return { line, column: columnAt(text, rest) }
      }
      rest -= text.length + 1
    }
    return this.end
  }

  #line(line: number): string {
    return this.#lines[line] ?? ""
  }

  #point(position: Position): Point {
    const { line, column } = this.clamp(position)
    return { line, index: indexAt(this.#line(line), column) }
  }

  #points(range: Range): { start: Point; end: Point } {
    const { start, end } = ordered(range)
    return { start: this.#point(start), end: this.#point(end) }
  }

  /** The position at `point`, or after the character it falls in when an edit made one there. */
  #positionAfter(point: Point): Position {
    const text = this.#line(point.line)
    const column = columnAt(text, point.index)
    const inside = indexAt(text, column) < point.index
    return { line: point.line, column: inside ? column + 1 : column }
  }

  #slice(start: Point, end: Point): string {
    if (start.line === end.line) {
      return this.#line(start.line).slice(start.index, end.index)
    }
    return [
      this.#line(start.line).slice(start.index),
      ...this.#lines.slice(start.line + 1, end.line),
      this.#line(end.line).slice(0, end.index),
    ].join("\n")
  }

  #splice(start: Point, end: Point, text: string): void {
    const head = this.#line(start.line).slice(0, start.index)
    const tail = this.#line(end.line).slice(end.index)
    // Not `splice(...lines)`: a large paste would pass more arguments than the stack holds.
    this.#lines = this.#lines
      .slice(0, start.line)
      .concat((head + text + tail).split("\n"), this.#lines.slice(end.line + 1))
  }

  /**
   * Moves the marks as an edit from `start` does, which ended on the line `removedEnd` and now ends on
   * `insertedEnd`. As in vim, those of the line where it starts stay there, and so do those after it
   * while there are lines. Only those of a line that is joined to another one go to another column.
   */
  #moveMarks(
    start: Point,
    removedEnd: number,
    insertedEnd: number,
    lines: LineChange | undefined,
  ): void {
    if (lines !== undefined) {
      this.#marks = movedMarks(this.#marks, lines)
      return
    }
    const { line } = start
    const kept = Math.min(removedEnd, insertedEnd)
    if (removedEnd === insertedEnd) {
      return
    }
    if (insertedEnd === line) {
      const length = columnAt(this.#line(line), start.index)
      this.#marks = this.#marks.map((mark) => {
        const isInside = mark.line > line && mark.line < removedEnd && isCapitalMark(mark.name)
        return isInside || mark.line === removedEnd
          ? { name: mark.name, line, column: mark.column + length }
          : mark
      })
    }
    this.#marks = movedMarks(this.#marks, {
      first: kept + 1,
      removed: removedEnd - kept,
      added: insertedEnd - kept,
    })
  }

  /** Moves the marks as the undo of an edit does, or its redo: as in vim, by whole lines. */
  #reverseMarks({ start, removed, end, lines }: Edit, isUndo: boolean): void {
    const change = lines ?? {
      first: start.line,
      removed: endOf(start, removed).line - start.line + 1,
      added: end.line - start.line + 1,
    }
    if (change.removed !== change.added) {
      this.#marks = movedMarks(this.#marks, {
        first: change.first,
        removed: isUndo ? change.added : change.removed,
        added: isUndo ? change.removed : change.added,
      })
    }
  }

  #record(edit: Edit, before: Position, marks: readonly Mark[]): void {
    this.#redo = []
    if (this.#groupDepth === 0) {
      this.#undo.push({ edits: [edit], before, after: this.#cursor, marks })
      return
    }
    const last = this.#groupEdits.at(-1)
    if (last === undefined) {
      this.#groupMarks = marks
    }
    // Typing is one insertion that grows, so undoing a long session stays one replacement.
    if (
      last !== undefined &&
      edit.removed === "" &&
      last.end.line === edit.start.line &&
      last.end.index === edit.start.index &&
      (edit.lines === undefined || last.lines !== undefined)
    ) {
      const { lines } = last
      const added = edit.end.line - edit.start.line
      this.#groupEdits[this.#groupEdits.length - 1] = {
        start: last.start,
        removed: last.removed,
        inserted: last.inserted + edit.inserted,
        end: edit.end,
        lines:
          lines === undefined || added === 0
            ? lines
            : { first: lines.first, removed: lines.removed, added: lines.added + added },
      }
      return
    }
    this.#groupEdits.push(edit)
  }

  #closeGroups(): void {
    this.#groupDepth = Math.min(this.#groupDepth, 1)
    this.endGroup()
  }

  #restoreCursor(position: Position): void {
    this.#cursor = position
    this.clearSelection()
  }
}
