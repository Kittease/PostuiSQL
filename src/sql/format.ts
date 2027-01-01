// The SQL formatter. It decides the space between tokens and the case of keywords, nothing else:
// every token stays, in the same order. The layout depends on the tokens and not on the spaces
// between them, apart from the line breaks around comments, those between statements, and those of
// statements that are not queries. This is what makes formatting twice the same as formatting once.
import type { Dialect } from "../core/dialect.ts"
import {
  type Clause,
  countBreaks,
  type Group,
  keywordAt,
  type Node,
  readScript,
  type Statement,
  type Word,
} from "./format-tree.ts"
import { type Statement as SqlStatement, splitStatements } from "./statements.ts"
import { type Token, tokenize } from "./tokenizer.ts"

/** The width that lines stay under when they can be broken. */
const maxWidth = 80
const indentWidth = 2

/** What goes before a token. */
interface Gap {
  /** Line breaks, or 0 to stay on the line. */
  breaks: number
  /** Spaces after the line breaks, or since the previous token. */
  spaces: number
  /** Spaces before the token if it starts a line although `breaks` is 0. */
  hang: number
  /** The text of the token. */
  text: string
}

/** The width of a token on its first line, in UTF-16 code units: an estimate is enough here. */
function widthOf(text: string): number {
  const end = text.search(/[\n\r]/)
  return end === -1 ? text.length : end
}

/** The comments before a word in the source make it, or one of them, start a line. */
function hasLineBreak(word: Word): boolean {
  if (word.startsLine) return true
  if (word.comments.length === 0) return false
  return word.breaks > 0 || word.comments.some((comment) => comment.breaks > 0)
}

function measureWord(word: Word, isFirst: boolean): number {
  let width = (word.space && !isFirst ? 1 : 0) + widthOf(word.text)
  if (isFirst) return width
  if (hasLineBreak(word)) return Number.POSITIVE_INFINITY
  for (const comment of word.comments) width += widthOf(comment.text) + 1
  return width
}

function measureGroup(group: Group): number {
  if (group.width === -1) {
    const isQuery = group.clauses.length > 1 || group.clauses.some(hasLogic)
    group.width = isQuery
      ? Number.POSITIVE_INFINITY
      : measure(group.children, false) + measureWord(group.close, false)
  }
  return group.width
}

/**
 * The width of nodes on one line, infinite when they cannot be. With `isFirst` the comments before
 * the first word do not count: they are above the line, or will be.
 */
function measure(nodes: Node[], isFirst: boolean): number {
  let width = 0
  let first = isFirst
  for (const { word, group } of nodes) {
    if (word !== undefined) width += measureWord(word, first)
    if (group !== undefined) width += measureWord(group.open, first) + measureGroup(group)
    first = false
  }
  return width
}

/** The indexes of the `AND` and `OR` that join conditions; the `AND` of `BETWEEN` does not. */
function logicIndexes(nodes: Node[]): Set<number> {
  const indexes = new Set<number>()
  let betweens = 0
  for (let index = 0; index < nodes.length; index += 1) {
    const keyword = keywordAt(nodes, index)
    if (keyword === "between") betweens += 1
    else if (keyword === "and" && betweens > 0) betweens -= 1
    else if (keyword === "and" || keyword === "or") indexes.add(index)
  }
  return indexes
}

/** Tells whether a clause has conditions that go on several lines whatever their width. */
function hasLogic(clause: Clause): boolean {
  return clause.style === "conditions" && logicIndexes(clause.nodes).size > 0
}

/** Splits nodes before each index that `starts` accepts. */
function splitBefore(nodes: Node[], starts: (index: number) => boolean): Node[][] {
  const parts: Node[][] = []
  let part: Node[] = []
  for (let index = 0; index < nodes.length; index += 1) {
    if (index > 0 && starts(index)) {
      parts.push(part)
      part = []
    }
    part.push(nodes[index] as Node)
  }
  if (part.length > 0) parts.push(part)
  return parts
}

function isComma(node: Node | undefined): boolean {
  return node?.word?.text === ","
}

/** Splits a list into items, each with the comma that follows it. */
function splitItems(nodes: Node[]): Node[][] {
  return splitBefore(nodes, (index) => isComma(nodes[index - 1]))
}

/** Tells whether an item is a plain value, such as `-1`: many of them share a line. */
function isValue(item: Node[]): boolean {
  return item.every(
    ({ word }) =>
      word !== undefined &&
      (word.text === "," ||
        word.unary ||
        /^(string|number|positional-parameter|named-parameter)$/.test(word.kind)),
  )
}

/** Splits the definition of a window into partition, order and frame; anything else is one part. */
function splitWindow(nodes: Node[]): Node[][] {
  if (!/^(partition|order)$/.test(keywordAt(nodes, 0))) return [nodes]
  return splitBefore(nodes, (index) =>
    /^(order|rows|range|groups)$/.test(nodes[index]?.word?.text.toLowerCase() ?? ""),
  )
}

/** Tells whether brackets hold one plain expression, such as `[1 + n]`: breaking them is ugly. */
function isSmall({ open, children }: Group): boolean {
  return (
    open.keyword !== "case" &&
    children.every(({ word }) => word !== undefined && word.text !== ",") &&
    logicIndexes(children).size === 0 &&
    splitWindow(children).length === 1
  )
}

/** Decides what goes before every token that is not whitespace, and its case. */
function layOut(tokens: Token[], dialect: Dialect): Gap[] {
  const gaps: Gap[] = []
  /** The indentation of the current line, and where it ends so far. */
  let indent = 0
  let column = 0
  /** The last word written, or an empty string. */
  let before = ""

  function write(index: number, text: string, breaks: number, spaces: number, hang: number): void {
    gaps[index] = { breaks, spaces, hang, text }
    if (breaks > 0) {
      indent = spaces
      column = 0
    }
    const lastLine = Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1
    column = lastLine > 0 ? text.length - lastLine : column + spaces + text.length
  }

  /**
   * Writes a word and the comments before it.
   *
   * @param at The indentation of the line it starts, or undefined to stay on the line.
   * @param hang The indentation when a comment makes it start a line all the same.
   * @param commentIndent The indentation of the comments when they are not aligned with the word.
   */
  function place(word: Word, at: number | undefined, hang: number, commentIndent?: number): void {
    const { comments } = word
    const maxBreaks = word.startsStatement ? 2 : 1
    const target = at ?? hang
    // A comment on a line of its own, or at the end of one, brings the line break. Otherwise the
    // comments go with the word after a comma or a bracket, and with what they follow elsewhere.
    const isMissing = at !== undefined && !(comments.length > 0 && hasLineBreak(word))
    const goesFirst = /^[([,;]?$/.test(before)

    for (const [position, comment] of comments.entries()) {
      const isBroken = isMissing && goesFirst && position === 0
      const wanted = Math.max(Math.min(comment.breaks, maxBreaks), isBroken ? 1 : 0)
      const breaks = comment.index === 0 ? 0 : wanted
      const isTight = position === 0 && /^[([]?$/.test(before)
      const own = commentIndent ?? target
      write(comment.index, comment.text, breaks, breaks > 0 ? own : isTight ? 0 : 1, own)
    }

    if (word.text === "") return
    const isBroken = word.startsLine || (isMissing && !(goesFirst && comments.length > 0))
    const wanted = comments.length > 0 || word.startsStatement ? word.breaks : 0
    const breaks = word.index === 0 ? 0 : Math.max(Math.min(wanted, maxBreaks), isBroken ? 1 : 0)
    const isApart = comments.length > 0 ? !/^[)\],;]$/.test(word.text) : word.space
    write(word.index, word.text, breaks, breaks > 0 ? target : isApart ? 1 : 0, target)
    before = word.text
  }

  /** Writes nodes on the current line, or from a new one at `at`. */
  function placeFlat(nodes: Node[], at: number | undefined, hang: number): void {
    let first = at
    for (const { word, group } of nodes) {
      if (word !== undefined) place(word, first, hang)
      if (group !== undefined) {
        place(group.open, first, hang)
        placeFlat(group.children, undefined, hang)
        place(group.close, undefined, hang)
      }
      first = undefined
    }
  }

  /**
   * Writes nodes one after the other, breaking the groups that do not fit.
   *
   * @param breaks The indexes of the nodes that start a line, at `hang`.
   * @param isPrefix A line that is too long stays so: only a group that does not fit is broken.
   */
  function placeFlow(
    nodes: Node[],
    at: number | undefined,
    hang: number,
    breaks: ReadonlySet<number> = new Set(),
    isPrefix = false,
  ): void {
    for (let index = 0; index < nodes.length; index += 1) {
      const { word, group } = nodes[index] as Node
      const start = index === 0 ? at : breaks.has(index) ? hang : undefined
      if (word !== undefined) place(word, start, hang)
      if (group === undefined) continue
      // What follows the group must fit too, up to where the line can be broken.
      let tail = 0
      const end = isPrefix ? 0 : nodes.length
      for (let after = index + 1; after < end && !breaks.has(after); after += 1) {
        const next = nodes[after]
        if (next?.word === undefined || hasLineBreak(next.word)) break
        tail += measureWord(next.word, false)
      }
      // WHERE a IN (...) AND b: the lines of the first condition are aligned with the next ones.
      placeGroup(group, start, hang, tail, breaks.size > 0 ? hang : undefined)
    }
  }

  /** Like `placeFlow`, but with a line per condition when they do not fit on this one. */
  function placeConditions(nodes: Node[], at: number | undefined, hang: number): void {
    const start = at ?? column
    const fits = start + measure(nodes, true) <= maxWidth
    placeFlow(nodes, at, hang, fits ? new Set() : logicIndexes(nodes))
  }

  /**
   * Writes a group on the line if it fits with the `tail` characters that follow it, else on
   * several lines, the last one at `closeAt` or aligned with the line that opens the group.
   */
  function placeGroup(
    group: Group,
    at: number | undefined,
    hang: number,
    tail: number,
    closeAt: number | undefined,
  ): void {
    const { open, children, close, clauses } = group
    place(open, at, hang)
    const outer = closeAt ?? indent
    const inner = outer + indentWidth
    const width = measureGroup(group)
    if (column + width + tail <= maxWidth || (Number.isFinite(width) && isSmall(group))) {
      placeFlat(children, undefined, inner)
      place(close, undefined, outer, inner)
      return
    }

    if (clauses.length > 0) {
      placeClauses(clauses, inner)
    } else if (open.keyword === "case") {
      const parts = splitBefore(children, (index) =>
        /^(when|else)$/.test(keywordAt(children, index)),
      )
      for (const [index, part] of parts.entries()) {
        const isOperand = index === 0 && keywordAt(part, 0) !== "when"
        placeConditions(part, isOperand ? undefined : inner, inner + indentWidth)
      }
    } else {
      placeItems(children, inner)
    }
    place(close, outer, outer, inner)
  }

  /** Writes the content of brackets that hold no query, on lines of its own. */
  function placeItems(nodes: Node[], at: number): void {
    const items = splitItems(nodes)
    const parts = splitWindow(nodes)
    if (parts.length > 1) {
      for (const part of parts) placeFlow(part, at, at + indentWidth)
    } else if (items.length === 1) {
      const isFilter = keywordAt(nodes, 0) === "where"
      placeConditions(nodes, at, isFilter ? at + indentWidth : at)
    } else {
      placeList(items, at, items.every(isValue))
    }
  }

  /** Writes one item per line, or as many as fit when `isFilled`. */
  function placeList(items: Node[][], at: number, isFilled: boolean): void {
    let continues = false
    for (const [index, item] of items.entries()) {
      const fits = isFilled && index > 0 && column + 1 + measure(item, true) <= maxWidth
      const start = continues || fits ? undefined : at
      const comma = item[item.length - 1]
      if (!isComma(comma) || comma?.word === undefined) {
        placeConditions(item, start, at + indentWidth)
        continue
      }
      placeConditions(item.slice(0, -1), start, at + indentWidth)
      place(comma.word, undefined, at)
      // A comma that a comment pushed to the next line has its item on that line.
      continues = hasLineBreak(comma.word)
    }
  }

  function placeClause(clause: Clause, at: number): void {
    const { style, nodes, head } = clause
    const inner = at + indentWidth
    const items = splitItems(nodes.slice(head))
    if (style === "conditions") {
      placeFlow(nodes, at, inner, logicIndexes(nodes))
    } else if (at + measure(nodes, true) <= maxWidth) {
      placeFlat(nodes, at, inner)
    } else if (style === "list" && items.length > 1) {
      placeFlow(nodes.slice(0, head), at, inner)
      placeList(items, inner, false)
    } else if (style === "ctes") {
      for (const [index, item] of items.entries()) {
        const part = index === 0 ? nodes.slice(0, head).concat(item) : item
        placeFlow(part, at, inner)
      }
    } else {
      placeConditions(nodes, at, inner)
    }
  }

  function placeClauses(clauses: Clause[], at: number): void {
    for (const clause of clauses) placeClause(clause, at)
  }

  /** Writes a statement that is not a query on the lines its author chose. */
  function placePrefix(nodes: Node[]): void {
    const definition = nodes.findIndex(({ group }) => group !== undefined)
    const isTable = nodes.slice(0, definition).some(({ word }) => word?.keyword === "table")
    const table =
      isTable && nodes[definition - 1]?.word?.keyword === "" ? nodes[definition] : undefined
    const columns = table?.group
    if (keywordAt(nodes, 0) === "create" && columns?.open.text === "(") {
      // One column per line, even when they fit on one.
      columns.open.space = true
      if (splitItems(columns.children).length > 1) columns.width = Number.POSITIVE_INFINITY
    }

    const breaks = new Set<number>()
    for (const [index, { word }] of nodes.entries()) {
      if (index > 0 && word !== undefined && word.breaks > 0) breaks.add(index)
    }
    placeFlow(nodes, 0, indentWidth, breaks, true)
  }

  function placeStatement({ prefix, clauses, semicolon }: Statement): void {
    placePrefix(prefix)
    placeClauses(clauses, 0)
    if (semicolon !== undefined) place(semicolon, undefined, 0)
  }

  const { statements, end } = readScript(tokens, dialect)
  for (const statement of statements) placeStatement(statement)
  place(end, undefined, 0)
  return gaps
}

/** Tells whether two texts have the same tokens, apart from whitespace and the case of keywords. */
function haveSameTokens(before: Token[], after: Token[]): boolean {
  const left = before.filter((token) => token.kind !== "whitespace")
  const right = after.filter((token) => token.kind !== "whitespace")
  return (
    left.length === right.length &&
    left.every((token, index) => {
      const other = right[index]
      if (token.kind !== other?.kind) return false
      return token.kind === "keyword"
        ? token.text.toLowerCase() === other.text.toLowerCase()
        : token.text === other.text
    })
  )
}

/** The statements that hold others, when the dialect keeps them as they were written. */
function bodiesIn(sql: string, tokens: Token[], dialect: Dialect): SqlStatement[] {
  if (!dialect.words.format.keepsBodies) return []
  const semicolons = tokens.filter((token) => token.text === ";").map((token) => token.start)
  let next = 0
  return splitStatements(sql, dialect).filter(({ start, end }) => {
    while (next < semicolons.length && (semicolons[next] ?? 0) < start) next += 1
    return next < semicolons.length && (semicolons[next] ?? 0) < end
  })
}

/** Formats what is between two offsets, each at the start or the end of a line. */
function formatBetween(sql: string, from: number, to: number, dialect: Dialect): string {
  const tokens = tokenize(sql, dialect)
  const gaps = layOut(tokens, dialect)
  const newline = sql.includes("\r\n") ? "\r\n" : "\n"
  let text = ""
  /** The end of the last token written; before `from` as long as there is none. */
  let previous = from === 0 ? 0 : -1
  let index = -1
  const bodies = bodiesIn(sql, tokens, dialect)
  let body = 0

  for (const token of tokens) {
    if (token.kind === "whitespace") continue
    index += 1
    if (token.start >= to) break
    while (body < bodies.length && (bodies[body]?.end ?? 0) <= token.start) body += 1
    const bodyStart = body < bodies.length ? (bodies[body]?.start ?? sql.length) : sql.length
    if (token.end <= from) {
      if (token.end === from) previous = from
      continue
    }
    const gap = gaps[index] as Gap
    if (token.start < from) {
      // The end of a string or comment that starts above: its text is not ours to change.
      text += sql.slice(from, Math.min(token.end, to))
    } else if (token.start > bodyStart) {
      text += sql.slice(previous === -1 ? from : previous, Math.min(token.end, to))
    } else {
      if (previous === -1) {
        const indent = gap.breaks > 0 ? gap.spaces : gap.hang
        text += newline.repeat(countBreaks(sql.slice(from, token.start))) + " ".repeat(indent)
      } else {
        text += newline.repeat(gap.breaks) + " ".repeat(gap.spaces)
      }
      const isWritten = token.end <= to && token.start !== bodyStart
      text += isWritten ? gap.text : sql.slice(token.start, Math.min(token.end, to))
    }
    previous = token.end
  }

  if (previous < to) {
    const breaks = countBreaks(sql.slice(previous === -1 ? from : previous, to))
    // The text ends with one line break if it had any; blank lines before other lines stay.
    const isEnd = to === sql.length && previous !== -1
    text += newline.repeat(isEnd ? Math.min(breaks, text === "" ? 0 : 1) : breaks)
  }

  // A last guard: SQL that says something else is worse than SQL that is not formatted.
  const result = sql.slice(0, from) + text + sql.slice(to)
  return haveSameTokens(tokens, tokenize(result, dialect)) ? text : sql.slice(from, to)
}

/**
 * Formats a whole text: keywords in upper case, a line per clause, long lists and sub-selects
 * indented. Comments stay where they are. It accepts any text, unfinished SQL included.
 */
export function formatSql(sql: string, dialect: Dialect): string {
  return formatBetween(sql, 0, sql.length, dialect)
}

/**
 * Formats some lines of a text, and returns what replaces them, without the last line break. They
 * become what they would be if the whole text was formatted, except that the first one stays the
 * start of a line and the last one the end of a line.
 *
 * @param first The first line, counting from 0.
 * @param last The last line, included.
 */
export function formatLines(sql: string, first: number, last: number, dialect: Dialect): string {
  const starts = [0]
  for (const { index, 0: text } of sql.matchAll(/\r\n|\r|\n/g)) starts.push(index + text.length)
  const from = starts[Math.max(first, 0)]
  if (from === undefined || last < first) return ""
  const next = starts[last + 1]
  let to = next ?? sql.length
  if (next !== undefined) to -= sql.slice(from, next).endsWith("\r\n") ? 2 : 1
  return formatBetween(sql, from, to, dialect)
}
