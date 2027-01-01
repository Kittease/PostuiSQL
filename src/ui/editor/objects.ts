// The text objects of the SQL editor: what `iw`, `a(` or `ip` cover around the cursor, without moving
// anything. They are those of vim 9.1, apart from two: a doubled quote is a part of its string, as in
// SQL, and `is` and `as` are statements where vim has sentences.
//
// One that is not possible, such as `d9iw` on the last word, changes nothing, where vim can leave the
// cursor or the selection elsewhere. `scripts/vim-cases.ts` compares the cases of the tests with vim.
import { indexOfStatementAt, type Statement } from "../../sql/statements.ts"
import { isBefore, isSamePosition, ordered, type Position, type TextBuffer } from "./buffer.ts"
import { columnAt, indexAt } from "./graphemes.ts"
import { kindReader, type MotionSpan } from "./motions.ts"

/** What a text object starts from, besides the text and its cursor. */
export interface ObjectInput {
  /** The count typed before the object, or undefined. */
  count: number | undefined
  /** Where the selection started, in visual mode. Undefined after an operator. */
  anchor: Position | undefined
  /** Whether whole lines are selected. */
  isLines: boolean
  /** The statements of the text, which are only read when they are asked for. */
  statements: () => readonly Statement[]
}

/** What a text object covers. */
export interface ObjectTarget {
  /** In visual mode, where the selection starts. It is after `to` when it was selected backwards. */
  start: Position
  /** In visual mode, where the cursor goes. */
  to: Position
  /** What an operator covers between the two. In visual mode, `line` selects lines. */
  span: MotionSpan
}

/** Finds what is around the buffer's cursor. Undefined when there is nothing to select. */
export type TextObject = (buffer: TextBuffer, input: ObjectInput) => ObjectTarget | undefined

/** Whether nothing is selected yet, apart from the character that `v` starts with. */
function isFresh({ cursor }: TextBuffer, anchor: Position | undefined): boolean {
  return anchor === undefined || isSamePosition(anchor, cursor)
}

/** One more word or run of blanks. An `exclusive` one stops before the character at `to`. */
type WordStep = { readonly to: Position; readonly span: "inclusive" | "exclusive" }

/** Finds the words of a text, and the blanks between them. An empty line counts as a blank. */
class Words {
  readonly #kindsAt: ReturnType<typeof kindReader>
  readonly #last: number

  constructor(buffer: TextBuffer, isBig: boolean) {
    this.#kindsAt = kindReader(buffer, isBig)
    this.#last = buffer.lines.length - 1
  }

  isBlank({ line, column }: Position): boolean {
    return (this.#kindsAt(line)[column] ?? "blank") === "blank"
  }

  /** The first character of the word or of the blanks at a position, in its line. */
  startOf({ line, column }: Position): Position {
    const kinds = this.#kindsAt(line)
    let start = column
    while (start > 0 && kinds[start - 1] === kinds[column]) {
      start--
    }
    return { line, column: start }
  }

  /** The last character of the word or of the blanks at a position, in its line. */
  endOf({ line, column }: Position): Position {
    const kinds = this.#kindsAt(line)
    let end = column
    while (end + 1 < kinds.length && kinds[end + 1] === kinds[column]) {
      end++
    }
    return { line, column: end }
  }

  /** The next character, be it on the next line. */
  after({ line, column }: Position): Position | undefined {
    if (column + 1 < this.#kindsAt(line).length) {
      return { line, column: column + 1 }
    }
    return line === this.#last ? undefined : { line: line + 1, column: 0 }
  }

  /** The character before, be it on the line before. */
  before({ line, column }: Position): Position | undefined {
    if (column > 0) {
      return { line, column: column - 1 }
    }
    return line === 0
      ? undefined
      : { line: line - 1, column: Math.max(0, this.#kindsAt(line - 1).length - 1) }
  }

  #isEmptyLine(line: number): boolean {
    return this.#kindsAt(line).length === 0
  }

  /**
   * What a step forward covers from its first character: a word, the blanks up to the end of their
   * line, or both in the order of the text when `isWhole`.
   */
  forward(from: Position, isWhole: boolean): WordStep | undefined {
    if (this.isBlank(from) !== isWhole) {
      if (this.#isEmptyLine(from.line)) {
        const line = Math.min(from.line + 1, this.#last)
        return { to: { line, column: 0 }, span: "exclusive" }
      }
      const end = this.endOf(from)
      const next = { line: end.line, column: end.column + 1 }
      const hasBlanks =
        isWhole && next.column < this.#kindsAt(end.line).length && this.isBlank(next)
      return { to: hasBlanks ? this.endOf(next) : end, span: "inclusive" }
    }
    let at = from
    while (this.isBlank(at)) {
      const next = this.after(this.endOf(at))
      if (next === undefined) {
        return undefined
      }
      at = next
      if (this.#isEmptyLine(at.line)) {
        return { to: at, span: "inclusive" }
      }
    }
    return { to: this.endOf(at), span: "inclusive" }
  }

  /** As `forward`, towards the start of the text. */
  backward(from: Position, isWhole: boolean): Position {
    if (this.isBlank(from) !== isWhole) {
      const start = this.startOf(from)
      const previous = { line: start.line, column: start.column - 1 }
      return isWhole && previous.column >= 0 && this.isBlank(previous)
        ? this.startOf(previous)
        : start
    }
    let at = from
    while (this.isBlank(at)) {
      const previous = this.before(this.startOf(at))
      if (previous === undefined) {
        return { line: 0, column: 0 }
      }
      at = previous
      if (this.#isEmptyLine(at.line)) {
        return at
      }
    }
    return this.startOf(at)
  }
}

/**
 * `iw`, `aw`, `iW` and `aW`. Not possible when the text has fewer words than the count.
 *
 * @param isBig whether only blanks separate words, as for `iW`.
 * @param isWhole whether it takes the blanks after the word too, or else those before.
 */
export function wordObject(isBig: boolean, isWhole: boolean): TextObject {
  return (buffer, { count = 1, anchor }) => {
    const words = new Words(buffer, isBig)
    const { cursor } = buffer
    let start = anchor ?? cursor
    let step: WordStep = { to: cursor, span: "inclusive" }
    let left = count
    let wantsBlanks = false
    if (isFresh(buffer, anchor)) {
      start = words.startOf(cursor)
      wantsBlanks = isWhole && !words.isBlank(cursor)
      // An empty line is there to select, even when no line follows it.
      const first =
        !isWhole && buffer.lineLength(cursor.line) === 0 ? step : words.forward(start, isWhole)
      if (first === undefined) {
        return undefined
      }
      step = first
      left--
    }
    const isBackward = isBefore(step.to, start)
    for (; left > 0; left--) {
      const next = isBackward ? words.before(step.to) : words.after(step.to)
      if (next === undefined) {
        return undefined
      }
      const reached = isBackward
        ? { to: words.backward(next, isWhole), span: "inclusive" as const }
        : words.forward(next, isWhole)
      if (reached === undefined) {
        return undefined
      }
      step = reached
    }
    // Without blanks after the last word, it takes those before the first one, but not an indent.
    if (wantsBlanks && !words.isBlank(step.to) && start.column > 0) {
      const blanks = words.startOf({ line: start.line, column: start.column - 1 })
      if (words.isBlank(blanks) && blanks.column > 0) {
        start = blanks
      }
    }
    return { start, to: step.to, span: step.span }
  }
}

/** A place in the text as an index in the string of its line, where brackets and quotes are found. */
type Point = { readonly line: number; readonly index: number }

function pointOf({ lines }: TextBuffer, { line, column }: Position): Point {
  return { line, index: indexAt(lines[line] ?? "", column) }
}

function positionOf({ lines }: TextBuffer, { line, index }: Point): Position {
  return { line, column: columnAt(lines[line] ?? "", index) }
}

/** Whether an odd number of backslashes come before the character at `index`. */
function isEscaped(text: string, index: number): boolean {
  let start = index
  while (start > 0 && text.charAt(start - 1) === "\\") {
    start--
  }
  return (index - start) % 2 === 1
}

/** Whether the double quotes of a line go by pairs. Those of `\"` and `'"'` do not count. */
function hasPairedQuotes(text: string): boolean {
  let count = 0
  for (let index = 0; index < text.length; index++) {
    const character = text.charAt(index)
    if (character === "\\") {
      index++
    } else if (character === '"' && text.slice(Math.max(0, index - 1), index + 2) !== `'"'`) {
      count++
    }
  }
  return count % 2 === 0
}

/**
 * Finds the bracket `sought` that has no partner between it and `from`, where `partner` is the other
 * one of the pair. A bracket after a backslash does not count.
 */
function unmatched(
  lines: readonly string[],
  from: Point,
  step: 1 | -1,
  sought: string,
  partner: string,
): Point | undefined {
  let depth = 0
  let index = from.index + step
  for (let line = from.line; line >= 0 && line < lines.length; line += step) {
    const text = lines[line] ?? ""
    if (line !== from.line) {
      index = step === 1 ? 0 : text.length - 1
    }
    for (; index >= 0 && index < text.length; index += step) {
      const character = text.charAt(index)
      if ((character !== sought && character !== partner) || isEscaped(text, index)) {
        continue
      }
      if (character === partner) {
        depth++
      } else if (depth === 0) {
        return { line, index }
      } else {
        depth--
      }
    }
  }
  return undefined
}

/**
 * The bracket that closes the one at `from`. As in vim, those between double quotes, when the quotes
 * of the line go by pairs, and a single one between single quotes, do not count.
 */
function closingOf(
  lines: readonly string[],
  from: Point,
  open: string,
  close: string,
): Point | undefined {
  let depth = 0
  let index = from.index + 1
  for (let line = from.line; line < lines.length; line++) {
    const text = lines[line] ?? ""
    const isPaired = hasPairedQuotes(text)
    let isQuoted = false
    for (; index < text.length; index++) {
      const character = text.charAt(index)
      if (character === '"') {
        isQuoted = isPaired && !isEscaped(text, index) ? !isQuoted : isQuoted
      } else if (character === "'") {
        const length = text.charAt(index + 1) === "\\" ? 3 : 2
        index += text.charAt(index + length) === "'" ? length : 0
      } else if (
        (character === open || character === close) &&
        !isQuoted &&
        !isEscaped(text, index)
      ) {
        if (character === open) {
          depth++
        } else if (depth === 0) {
          return { line, index }
        } else {
          depth--
        }
      }
    }
    index = 0
  }
  return undefined
}

/**
 * What is between two brackets. The line break after the first one is left out, and so is the indent
 * of the last one.
 */
function insideOf(buffer: TextBuffer, open: Point, close: Point): ObjectTarget {
  const { lines } = buffer
  const isLineEnd = open.index + 1 >= (lines[open.line] ?? "").length
  const start = positionOf(
    buffer,
    isLineEnd ? { line: open.line + 1, index: 0 } : { line: open.line, index: open.index + 1 },
  )
  if ((lines[close.line] ?? "").slice(0, close.index).trim() === "") {
    return { start, to: { line: close.line, column: 0 }, span: "exclusive" }
  }
  const end = positionOf(buffer, close)
  return isSamePosition(start, end)
    ? { start, to: start, span: "exclusive" }
    : { start, to: { line: end.line, column: end.column - 1 }, span: "inclusive" }
}

/**
 * `i(`, `a(` and the same for the other brackets. The count is how many blocks to go outwards. When
 * the cursor is in none, it is the next one in the text.
 *
 * @param isWhole whether the brackets are covered too.
 */
export function blockObject(open: string, close: string, isWhole: boolean): TextObject {
  return (buffer, { count = 1, anchor }) => {
    const { lines, cursor } = buffer
    const selected = ordered({ start: anchor ?? cursor, end: cursor })
    let from = pointOf(buffer, selected.start)
    if (isFresh(buffer, anchor)) {
      const text = lines[from.line] ?? ""
      const index = open === "{" ? Math.max(from.index, text.search(/[^ \t]|$/)) : from.index
      // On the opening bracket, its block is the one.
      from = { line: from.line, index: text.charAt(index) === open ? index + 1 : index }
    }
    const isInside = unmatched(lines, from, -1, open, close) !== undefined
    for (let left = count; left > 0; left--) {
      const found = unmatched(lines, from, isInside ? -1 : 1, open, close)
      if (found === undefined) {
        return undefined
      }
      from = found
    }
    for (;;) {
      const end = closingOf(lines, from, open, close)
      if (end === undefined) {
        return undefined
      }
      if (isWhole) {
        return { start: positionOf(buffer, from), to: positionOf(buffer, end), span: "inclusive" }
      }
      const target = insideOf(buffer, from, end)
      if (anchor === undefined) {
        return target
      }
      if (target.span === "exclusive") {
        // A selection takes the character at its end: here, the line break before the last bracket.
        const line = target.to.line - 1
        target.to = { line, column: buffer.lineLength(line) }
      }
      if (isBefore(target.to, target.start)) {
        return undefined
      }
      if (
        isBefore(target.start, selected.start) ||
        isBefore(selected.end, target.to) ||
        isSamePosition(target.start, target.to)
      ) {
        return target
      }
      // What is selected already grows to the block around, except, as in vim, from a single character.
      const outer = unmatched(lines, from, -1, open, close)
      if (outer === undefined) {
        return undefined
      }
      from = outer
    }
  }
}

/**
 * The indexes of the quotes that open and close the strings of a line, in turn. Inside a string, a
 * backslash escapes a quote, as in vim, and so does another quote, as in SQL.
 */
function quotesOf(text: string, quote: string): number[] {
  const quotes: number[] = []
  for (let index = 0; index < text.length; index++) {
    const character = text.charAt(index)
    const isInside = quotes.length % 2 === 1
    const isDoubled = character === quote && text.charAt(index + 1) === quote
    if (isInside && (character === "\\" || isDoubled)) {
      index++
    } else if (character === quote) {
      quotes.push(index)
    }
  }
  return quotes
}

/**
 * The place in `quotes` of the one that opens what is around the cursor, or that comes next when
 * something is selected. The one after it closes it. Out of range when there is none.
 *
 * @param selecting which way the selection goes, or 0 without one.
 */
function openingAround(quotes: readonly number[], cursor: number, selecting: 1 | 0 | -1): number {
  const next = quotes.findIndex((index) => index >= cursor)
  const isOnQuote = quotes.includes(cursor)
  if (selecting === 0 && !isOnQuote) {
    // As in vim, the text between two strings is between quotes too.
    return next === -1 ? next : Math.max(0, next - 1)
  }
  if (selecting !== 0 && isOnQuote) {
    // The string on that side, or the text up to the quote there when it is the only one.
    return selecting === 1 ? next + (next + 2 < quotes.length ? 1 : 0) : next - (next >= 2 ? 2 : 1)
  }
  // Only the start of the line tells a quote that opens from one that closes.
  const found = selecting === -1 ? quotes.findLastIndex((index) => index <= cursor) : next
  return found === -1 ? found : found - (found % 2)
}

/**
 * `i'`, `a'` and the same for the other quotes, inside one line. With `isWhole`, it takes the quotes
 * and the blanks after them, or else those before. A count of 2 takes the quotes alone.
 */
export function quoteObject(quote: string, isWhole: boolean): TextObject {
  return (buffer, { count = 1, anchor }) => {
    const { cursor, lines } = buffer
    const text = lines[cursor.line] ?? ""
    const selected = ordered({ start: anchor ?? cursor, end: cursor })
    if (selected.start.line !== selected.end.line) {
      return undefined
    }
    const low = indexAt(text, selected.start.column)
    const high = indexAt(text, selected.end.column)
    const isSelected = low !== high
    const isBackward = anchor !== undefined && isBefore(cursor, anchor)
    const quotes = quotesOf(text, quote)
    const first = openingAround(
      quotes,
      isBackward ? low : high,
      isSelected ? (isBackward ? -1 : 1) : 0,
    )
    if (first < 0 || first + 1 >= quotes.length) {
      return undefined
    }
    let open = quotes[first] ?? 0
    let close = quotes[first + 1] ?? 0
    if (isWhole) {
      const after = /^[ \t]*/.exec(text.slice(close + 1))?.[0].length ?? 0
      const before = /[ \t]*$/.exec(text.slice(0, open))?.[0].length ?? 0
      close += after
      open -= after === 0 ? before : 0
    }
    // What `i'` selected takes its quotes when it is typed again.
    const isInside = isSelected && quotes.includes(low - 1) && quotes.includes(high + 1)
    const takesQuotes = isWhole || count > 1 || isInside
    const start = takesQuotes ? open : open + 1
    const to = takesQuotes ? close : close - 1
    const at = (index: number) => positionOf(buffer, { line: cursor.line, index })
    if (anchor === undefined && to < start) {
      return { start: at(start), to: at(start), span: "exclusive" }
    }
    // A selection that has a quote, or starts beside one, grows. Another one is replaced.
    const beside = isBackward ? high + 1 : low - 1
    const isKept =
      isSelected &&
      (quotes.some((index) => index >= low && index <= high) ||
        (!isInside && quotes.includes(beside)))
    return isBackward
      ? { start: at(isKept ? high : to), to: at(start), span: "inclusive" }
      : { start: at(isKept ? low : start), to: at(to), span: "inclusive" }
  }
}

/**
 * `ip` and `ap`: the lines up to a blank one, or the blank lines up to another one. With `isWhole`,
 * both, in the order of the text. Not possible when the text has fewer than the count.
 */
export function paragraphObject(isWhole: boolean): TextObject {
  return ({ lines, cursor }, { count = 1, anchor, isLines }) => {
    const isBlank = (line: number) => (lines[line] ?? "").trim() === ""
    /** The last line of the lines or of the blank lines at `line`, going by `step`. */
    const edgeOf = (line: number, step: 1 | -1): number => {
      let edge = line
      while (
        edge + step >= 0 &&
        edge + step < lines.length &&
        isBlank(edge + step) === isBlank(line)
      ) {
        edge += step
      }
      return edge
    }
    const last = lines.length - 1
    const parts = isWhole ? count * 2 : count

    /** What is selected already, and the next ones, as far as there are. */
    const extended = (from: Position): ObjectTarget | undefined => {
      const step = cursor.line < from.line ? -1 : 1
      const end = step === 1 ? last : 0
      if (cursor.line === end) {
        return undefined
      }
      let edge = cursor.line
      for (let left = parts; left > 0 && edge !== end; left--) {
        edge = edgeOf(edge + step, step)
      }
      // As in vim, several lines selected as characters stay so.
      const span = isLines ? "line" : "inclusive"
      return { start: from, to: { line: edge, column: 0 }, span }
    }
    if (anchor !== undefined && anchor.line !== cursor.line) {
      return extended(anchor)
    }

    let first = edgeOf(cursor.line, -1)
    let edge = edgeOf(cursor.line, 1)
    const isOneLine = first === edge
    for (let left = parts - 1; left > 0; left--) {
      if (edge === last) {
        // Only the blank lines after the last paragraph may be missing.
        if (!isWhole || left > 1 || isBlank(edge)) {
          return undefined
        }
        break
      }
      edge = edgeOf(edge + 1, 1)
    }
    if (anchor !== undefined && isLines && isOneLine) {
      return extended(anchor)
    }
    if (isWhole && !isBlank(first) && !isBlank(edge) && first > 0) {
      first = edgeOf(first - 1, -1)
    }
    return { start: { line: first, column: 0 }, to: { line: edge, column: 0 }, span: "line" }
  }
}

/**
 * What removing statements from `start` to `to` has to take so that the others look untouched: whole
 * lines when nothing else is on them, with the blank lines after them, or before them at the end of
 * the text. Otherwise, the blanks after them in their line, or else those before.
 */
function withBlanks(buffer: TextBuffer, start: Position, to: Position): ObjectTarget {
  const { lines } = buffer
  const before = (lines[start.line] ?? "").slice(0, pointOf(buffer, start).index)
  const after = (lines[to.line] ?? "").slice(
    pointOf(buffer, { line: to.line, column: to.column + 1 }).index,
  )
  if (before.trim() !== "" || after.trim() !== "") {
    const blanks = after.length - after.trimStart().length
    return blanks > 0
      ? { start, to: { line: to.line, column: to.column + blanks }, span: "inclusive" }
      : {
          start: {
            line: start.line,
            column: start.column - (before.length - before.trimEnd().length),
          },
          to,
          span: "inclusive",
        }
  }
  const isBlank = (line: number) => (lines[line] ?? "").trim() === ""
  let first = start.line
  let last = to.line
  while (last + 1 < lines.length && isBlank(last + 1)) {
    last++
  }
  if (last === to.line && last === lines.length - 1) {
    while (first > 0 && isBlank(first - 1)) {
      first--
    }
  }
  return {
    start: { line: first, column: 0 },
    to: { line: last, column: buffer.lineLength(last) },
    span: "line",
  }
}

/**
 * `is` and `as`: the statement that would run, or as many as the count, as far as there are. `is`
 * leaves its semicolon. What is selected already grows by the next ones.
 */
export function statementObject(isWhole: boolean): TextObject {
  return (buffer, { count = 1, anchor, isLines, statements }) => {
    const all = statements()
    const { cursor, selection } = buffer
    const endOf = ({ end, stop }: Statement) => (isWhole ? stop : end)
    const covers = (first: Statement, last: Statement): ObjectTarget => {
      const start = buffer.positionAt(first.start)
      const to = buffer.positionAt(endOf(last) - 1)
      return isWhole ? withBlanks(buffer, start, to) : { start, to, span: "inclusive" }
    }
    if (anchor === undefined || selection === undefined || isFresh(buffer, anchor)) {
      const index = indexOfStatementAt(all, buffer.text, buffer.offsetAt(cursor))
      const around = index === -1 ? [] : all.slice(index, index + count)
      const first = around.at(0)
      const last = around.at(-1)
      return first === undefined || last === undefined ? undefined : covers(first, last)
    }
    const span = isLines ? "line" : "inclusive"
    if (isBefore(cursor, anchor)) {
      const start = buffer.offsetAt(selection.start)
      const first = all
        .filter((statement) => statement.start < start)
        .slice(-count)
        .at(0)
      return first === undefined
        ? undefined
        : { start: anchor, to: buffer.positionAt(first.start), span }
    }
    const end = buffer.offsetAt(selection.end)
    const last = all
      .filter((statement) => endOf(statement) > end)
      .slice(0, count)
      .at(-1)
    return last === undefined ? undefined : { start: anchor, to: covers(last, last).to, span }
  }
}
