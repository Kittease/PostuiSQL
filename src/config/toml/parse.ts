// A TOML 1.0 reader that remembers where everything is written, so that `patch.ts` can change one
// value and leave the rest of a hand-written file alone. Dates are the only part left out.

/** A value of a TOML file. */
export type TomlValue = string | number | boolean | TomlList | TomlTable

/**
 * A list of a TOML file.
 *
 * It is a class, and not `TomlValue[]`, because scriptc 0.6.0 never stops following a union that
 * holds an array of itself: on Windows it then crashes with a stack overflow, without a message
 * (https://github.com/vercel-labs/scriptc/issues/5611). It does not look inside classes.
 */
export class TomlList {
  readonly items: readonly TomlValue[]

  constructor(items: readonly TomlValue[]) {
    this.items = items
  }
}

/** A table of a TOML file, or a whole file. */
export interface TomlTable {
  [key: string]: TomlValue
}

/** A mistake in a TOML file. The message starts with `file:line:column`. */
export class TomlError extends Error {
  readonly file: string
  /** Counted from 1. */
  readonly line: number
  /** Counted from 1, in characters. */
  readonly column: number

  constructor(reason: string, file: string, line: number, column: number) {
    super(`${file}:${line}:${column}: ${reason}`)
    this.name = "TomlError"
    this.file = file
    this.line = line
    this.column = column
  }
}

/** A part of the text, from `start` up to but not including `end`. */
export interface Span {
  start: number
  end: number
}

/** A string, number or boolean. */
export interface ScalarNode {
  kind: "scalar"
  span: Span
  value: string | number | boolean
}

/** An array between brackets. */
export interface ArrayNode {
  kind: "array"
  span: Span
  items: InlineNode[]
}

/** A table between braces. A table made by a dotted key inside the braces has no span. */
export interface InlineTableNode {
  kind: "inline-table"
  span: Span | undefined
  children: Map<string, InlineNode>
  names: Map<string, Span[]>
  /** Whether another dotted key may add to it. */
  open: boolean
}

/** What can be written at the right of an equals sign. */
export type InlineNode = ScalarNode | ArrayNode | InlineTableNode

/** A `key = value` line. */
export interface PairNode {
  kind: "pair"
  /** The whole lines, with the comments written directly above. */
  lines: Span
  value: InlineNode
}

/** A table made of lines: the root, a `[header]`, one `[[header]]`, or a dotted key. */
export interface TableNode {
  kind: "table"
  children: Map<string, Node>
  /** Everywhere the name of each child is written. */
  names: Map<string, Span[]>
  /** `implicit` when only the headers of its children mention it. */
  origin: "root" | "header" | "implicit" | "dotted"
  /** Its full name, without the positions in arrays of tables. */
  path: string[]
  /** For a dotted table, its name inside the section that holds it. */
  prefix: string[]
  /** The header with its lines, and the comments that touch them. */
  section: Span | undefined
  /** Where a new `key = value` line goes. Undefined when there is no section for it. */
  insertAt: number | undefined
}

/** All the `[[header]]` tables with the same name. */
export interface TableArrayNode {
  kind: "table-array"
  items: TableNode[]
}

/** Anything a table made of lines can hold. */
export type Node = PairNode | TableNode | TableArrayNode

interface Key {
  name: string
  span: Span
}

/**
 * How many tables and lists can be inside one another in a file. `[a.b]` counts for two, and so
 * does `[[a]]`: a list and the table in it. What reads and changes a file calls itself once per
 * level, and a Windows program whose stack overflows ends without a message.
 */
export const maxDepth = 100

/** Matches a key that needs no quotes. */
export const bareKey = /^[A-Za-z0-9_-]+$/

const integer = /^[+-]?(0|[1-9](_?[0-9])*)$/
const float = /^[+-]?(0|[1-9](_?[0-9])*)(\.[0-9](_?[0-9])*)?([eE][+-]?[0-9](_?[0-9])*)?$/
const prefixed = /^0(x[0-9A-Fa-f](_?[0-9A-Fa-f])*|o[0-7](_?[0-7])*|b[01](_?[01])*)$/
const date = /^([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{2}:[0-9]{2})/

const escapes = new Map([
  ["b", "\b"],
  ["t", "\t"],
  ["n", "\n"],
  ["f", "\f"],
  ["r", "\r"],
  ['"', '"'],
  ["\\", "\\"],
])

/** Reads a TOML text. `file` is only used to name the file in a `TomlError`. */
export function parseToml(text: string, file: string): TomlTable {
  return tableValue(parseTomlTree(withoutMark(text), file))
}

/** Removes the byte order mark that some Windows editors put at the start of a file. */
export function withoutMark(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text
}

/** Reads a TOML text, without byte order mark, into nodes that know where they are written. */
export function parseTomlTree(text: string, file: string): TableNode {
  return new Parser(text, file).parse()
}

/** Returns the plain value of a node. */
export function nodeValue(node: Node | InlineNode): TomlValue {
  switch (node.kind) {
    case "scalar":
      return node.value
    case "pair":
      return nodeValue(node.value)
    case "array":
      return new TomlList(node.items.map((item) => nodeValue(item)))
    case "table-array":
      return new TomlList(node.items.map((item) => nodeValue(item)))
    case "table":
      return tableValue(node)
    case "inline-table":
      return inlineTableValue(node)
  }
}

// The two kinds of tables are read apart because scriptc cannot compile a union of maps.
function tableValue(node: TableNode): TomlTable {
  const table: TomlTable = {}
  for (const [name, child] of node.children) {
    table[name] = nodeValue(child)
  }
  return table
}

function inlineTableValue(node: InlineTableNode): TomlTable {
  const table: TomlTable = {}
  for (const [name, child] of node.children) {
    table[name] = nodeValue(child)
  }
  return table
}

function newTable(origin: TableNode["origin"], path: string[], prefix: string[] = []): TableNode {
  return {
    kind: "table",
    children: new Map(),
    names: new Map(),
    origin,
    path,
    prefix,
    section: undefined,
    insertAt: undefined,
  }
}

function newInlineTable(open: boolean): InlineTableNode {
  return {
    kind: "inline-table",
    span: undefined,
    children: new Map(),
    names: new Map(),
    open,
  }
}

/** Remembers one more place where the name of a child is written. */
function recordName(names: Map<string, Span[]>, key: Key): void {
  const spans = names.get(key.name)
  if (spans === undefined) {
    names.set(key.name, [key.span])
  } else {
    spans.push(key.span)
  }
}

class Parser {
  private readonly text: string
  private readonly file: string
  private position = 0
  private readonly root = newTable("root", [])
  /** The table that `key = value` lines are added to. */
  private current = this.root
  /** How many tables and lists `current` is inside of, itself included and the root left out. */
  private currentDepth = 0

  constructor(text: string, file: string) {
    this.text = text
    this.file = file
  }

  parse(): TableNode {
    // Start of the comment lines that directly precede the current line.
    let comments: number | undefined
    // Whether nothing but comments was read since the last header or pair.
    let touching = false
    let firstHeader: number | undefined

    while (this.position < this.text.length) {
      const lineStart = this.position
      this.skipSpaces()
      const character = this.text[this.position]
      if (character === "#") {
        comments ??= lineStart
        this.endLine()
        continue
      }
      if (character === undefined || character === "\n" || character === "\r") {
        this.endLine()
        this.closeSection(touching, lineStart)
        touching = false
        comments = undefined
        continue
      }
      // A comment at the very top describes the file, not the line below it.
      const start = comments === undefined || comments === 0 ? lineStart : comments
      if (character === "[") {
        firstHeader ??= start
        this.header(start)
      } else {
        this.pair(start)
      }
      touching = true
      comments = undefined
    }
    this.closeSection(touching, this.position)
    this.root.insertAt ??= firstHeader ?? this.text.length
    return this.root
  }

  /** Makes the comments that directly follow a section part of it. */
  private closeSection(touching: boolean, end: number): void {
    if (touching && this.current.section !== undefined) {
      this.current.section.end = end
    }
  }

  private header(start: number): void {
    const opening = this.position
    const isArray = this.text.startsWith("[[", this.position)
    this.position += isArray ? 2 : 1
    const keys = this.keys()
    if (!this.text.startsWith(isArray ? "]]" : "]", this.position)) {
      this.fail(`Expected ${isArray ? "]]" : "]"} at the end of the table name.`)
    }
    this.position += isArray ? 2 : 1
    this.endLine()

    const path = keys.map((key) => key.name)
    const last = keys[keys.length - 1]
    if (last === undefined) {
      this.fail("Expected a name.")
    }
    let parent = this.root
    let depth = 0
    for (const key of keys.slice(0, -1)) {
      const isList = parent.children.get(key.name)?.kind === "table-array"
      depth = this.deeper(depth, isList ? 2 : 1, key.span.start)
      parent = this.enter(parent, key)
    }
    depth = this.deeper(depth, isArray ? 2 : 1, last.span.start)
    recordName(parent.names, last)

    const existing = parent.children.get(last.name)
    const shown = `[${this.text.slice(keys[0]?.span.start, last.span.end)}]`
    let table: TableNode
    if (isArray) {
      table = newTable("header", path)
      if (existing === undefined) {
        parent.children.set(last.name, { kind: "table-array", items: [table] })
      } else if (existing.kind === "table-array") {
        existing.items.push(table)
      } else {
        this.fail(`${shown} is already defined, and not as a list of tables.`, opening)
      }
    } else if (existing === undefined) {
      table = newTable("header", path)
      parent.children.set(last.name, table)
    } else if (existing.kind === "table" && existing.origin === "implicit") {
      table = existing
      table.origin = "header"
    } else {
      this.fail(`${shown} is already defined above.`, opening)
    }
    table.section = { start, end: this.position }
    table.insertAt = this.position
    this.current = table
    this.currentDepth = depth
  }

  /** Goes from a table to one of its children, on the way to the last name of a header. */
  private enter(parent: TableNode, key: Key): TableNode {
    recordName(parent.names, key)
    const child = parent.children.get(key.name)
    if (child === undefined) {
      const table = newTable("implicit", [...parent.path, key.name])
      parent.children.set(key.name, table)
      return table
    }
    if (child.kind === "table") {
      return child
    }
    const last = child.kind === "table-array" ? child.items[child.items.length - 1] : undefined
    return (
      last ?? this.fail(`${key.name} already has a value, so it cannot be a table.`, key.span.start)
    )
  }

  private pair(start: number): void {
    const keys = this.keys()
    const depth = this.depthOf(keys, this.currentDepth)
    this.equals()
    const value = this.value(depth)
    this.endLine()

    let table = this.current
    table.insertAt = this.position
    for (const key of keys.slice(0, -1)) {
      recordName(table.names, key)
      let child = table.children.get(key.name)
      if (child === undefined) {
        child = newTable("dotted", [...table.path, key.name], [...table.prefix, key.name])
        table.children.set(key.name, child)
      } else if (child.kind !== "table" || child.origin !== "dotted") {
        this.fail(`${key.name} is already defined above.`, key.span.start)
      }
      table = child
      table.insertAt = this.position
    }
    const last = keys[keys.length - 1]
    if (last === undefined) {
      this.fail("Expected a name.")
    }
    if (table.children.has(last.name)) {
      this.fail(`${last.name} is already defined above.`, last.span.start)
    }
    recordName(table.names, last)
    table.children.set(last.name, { kind: "pair", lines: { start, end: this.position }, value })
    if (this.current.section !== undefined) {
      this.current.section.end = this.position
    }
  }

  /** Returns the depth of the table that `a.b.c = value` adds `c` to, from the one it starts in. */
  private depthOf(keys: Key[], start: number): number {
    let depth = start
    for (const key of keys.slice(0, -1)) {
      depth = this.deeper(depth, 1, key.span.start)
    }
    return depth
  }

  /** Adds levels to a depth, and refuses to go past the limit. */
  private deeper(depth: number, levels: number, position: number): number {
    if (depth + levels > maxDepth) {
      this.fail(
        `This is nested too deep. At most ${maxDepth} tables and lists can be inside one another.`,
        position,
      )
    }
    return depth + levels
  }

  private equals(): void {
    if (this.text[this.position] !== "=") {
      this.fail("Expected = after the name.")
    }
    this.position++
    this.skipSpaces()
  }

  /** Reads `a.b."c d"` and the spaces around it. */
  private keys(): Key[] {
    const keys: Key[] = []
    do {
      if (keys.length > 0) {
        this.position++
      }
      this.skipSpaces()
      keys.push(this.key())
      this.skipSpaces()
    } while (this.text[this.position] === ".")
    return keys
  }

  private key(): Key {
    const start = this.position
    const quote = this.text[start]
    let name = ""
    if (quote === '"') {
      name = this.basicString()
    } else if (quote === "'") {
      name = this.literalString()
    } else {
      while (bareKey.test(this.text.charAt(this.position))) {
        this.position++
      }
      name = this.text.slice(start, this.position)
      if (name === "") {
        this.fail("Expected a name.")
      }
    }
    if (name === "__proto__") {
      // Setting it on an object would change what the object inherits instead of adding a key.
      this.fail("__proto__ cannot be used as a name.", start)
    }
    return { name, span: { start, end: this.position } }
  }

  /** Reads a value. `depth` is how many tables and lists it is inside of. */
  private value(depth: number): InlineNode {
    const start = this.position
    switch (this.text[start]) {
      case '"': {
        const multiline = this.text.startsWith('"""', start)
        const value = multiline ? this.multilineString('"') : this.basicString()
        return { kind: "scalar", span: { start, end: this.position }, value }
      }
      case "'": {
        const multiline = this.text.startsWith("'''", start)
        const value = multiline ? this.multilineString("'") : this.literalString()
        return { kind: "scalar", span: { start, end: this.position }, value }
      }
      case "[":
        return this.array(this.deeper(depth, 1, start))
      case "{":
        return this.inlineTable(this.deeper(depth, 1, start))
      default: {
        const value = this.word()
        return { kind: "scalar", span: { start, end: this.position }, value }
      }
    }
  }

  /** Reads a boolean or a number. */
  private word(): number | boolean {
    const start = this.position
    while (/^[A-Za-z0-9_+.:-]$/.test(this.text.charAt(this.position))) {
      this.position++
    }
    const word = this.text.slice(start, this.position)
    if (word === "true" || word === "false") {
      return word === "true"
    }
    if (integer.test(word) || prefixed.test(word)) {
      const value = Number(word.replaceAll("_", ""))
      if (!Number.isSafeInteger(value)) {
        this.fail(`${word} is too large. Put it in quotes.`, start)
      }
      return value
    }
    if (float.test(word)) {
      return Number(word.replaceAll("_", ""))
    }
    switch (word) {
      case "inf":
      case "+inf":
        return Number.POSITIVE_INFINITY
      case "-inf":
        return Number.NEGATIVE_INFINITY
      case "nan":
      case "+nan":
      case "-nan":
        return Number.NaN
      case "":
        return this.fail("Expected a value.", start)
    }
    return this.fail(
      date.test(word)
        ? "Dates are not supported. Put the date in quotes."
        : `${word} is not a value. Text must be in quotes.`,
      start,
    )
  }

  private array(depth: number): ArrayNode {
    const start = this.position
    const items: InlineNode[] = []
    this.position++
    for (;;) {
      this.skipLines()
      if (this.text[this.position] === "]") {
        break
      }
      this.failAtEnd("This list is never closed. Add the missing ].", start)
      items.push(this.value(depth))
      this.skipLines()
      if (this.text[this.position] === ",") {
        this.position++
      } else if (this.text[this.position] !== "]") {
        this.failAtEnd("This list is never closed. Add the missing ].", start)
        this.fail("Expected , or ] in the list.")
      }
    }
    this.position++
    return { kind: "array", span: { start, end: this.position }, items }
  }

  private inlineTable(depth: number): InlineTableNode {
    const start = this.position
    const table = newInlineTable(false)
    this.position++
    this.skipSpaces()
    if (this.text[this.position] !== "}") {
      for (;;) {
        this.inlinePair(table, depth)
        this.skipSpaces()
        if (this.text[this.position] === "}") {
          break
        }
        if (this.text[this.position] !== ",") {
          this.fail("Expected , or } on the same line.")
        }
        this.position++
      }
    }
    this.position++
    table.span = { start, end: this.position }
    return table
  }

  private inlinePair(table: InlineTableNode, tableDepth: number): void {
    const keys = this.keys()
    const depth = this.depthOf(keys, tableDepth)
    this.equals()
    const value = this.value(depth)
    let parent = table
    keys.forEach((key, index) => {
      const child = parent.children.get(key.name)
      recordName(parent.names, key)
      if (index === keys.length - 1 && child === undefined) {
        parent.children.set(key.name, value)
      } else if (index < keys.length - 1 && child === undefined) {
        const next = newInlineTable(true)
        parent.children.set(key.name, next)
        parent = next
      } else if (index < keys.length - 1 && child?.kind === "inline-table" && child.open) {
        parent = child
      } else {
        this.fail(`${key.name} is already defined above.`, key.span.start)
      }
    })
  }

  private literalString(): string {
    const start = this.position
    const end = this.text.indexOf("'", start + 1)
    const value = this.text.slice(start + 1, end)
    if (end === -1 || value.includes("\n")) {
      this.fail("This text is never closed. Add the missing '.", start)
    }
    this.checkCharacters(start + 1, end)
    this.position = end + 1
    return value
  }

  private basicString(): string {
    const start = this.position
    this.position++
    let value = ""
    for (;;) {
      const chunk = this.position
      while (!isSpecial(this.text[this.position])) {
        this.position++
      }
      this.checkCharacters(chunk, this.position)
      value += this.text.slice(chunk, this.position)
      const character = this.text[this.position]
      if (character === "\\") {
        value += this.escape()
      } else if (character === '"') {
        this.position++
        return value
      } else {
        this.fail('This text is never closed. Add the missing ".', start)
      }
    }
  }

  private multilineString(quote: '"' | "'"): string {
    const start = this.position
    const closing = quote.repeat(3)
    this.position += 3
    this.newline()
    let value = ""
    for (;;) {
      const chunk = this.position
      while (!isSpecial(this.text[this.position]) && this.text[this.position] !== quote) {
        this.position++
      }
      // A checkout with Windows line endings must not change the text.
      const lineEnd = this.text[this.position] === "\n" && this.text[this.position - 1] === "\r"
      const end = lineEnd && this.position > chunk ? this.position - 1 : this.position
      this.checkCharacters(chunk, end)
      value += this.text.slice(chunk, end)
      const character = this.text[this.position]
      if (character === undefined) {
        this.fail(`This text is never closed. Add the missing ${closing}.`, start)
      } else if (character === "\\" && quote === '"') {
        value += this.lineContinuation() ? "" : this.escape()
      } else if (character === quote && this.text.startsWith(closing, this.position)) {
        // Up to two quotes may touch the closing ones.
        let quotes = 3
        while (quotes < 5 && this.text[this.position + quotes] === quote) {
          quotes++
        }
        this.position += quotes
        return value + quote.repeat(quotes - 3)
      } else {
        value += character
        this.position++
      }
    }
  }

  /** Skips a backslash at the end of a line with all the blanks that follow it. */
  private lineContinuation(): boolean {
    const match = /^\\[ \t]*\r?\n/.exec(this.text.slice(this.position, this.lineEnd()))
    if (match === null) {
      return false
    }
    this.position += match[0].length
    while (/^[ \t\r\n]$/.test(this.text.charAt(this.position))) {
      this.position++
    }
    return true
  }

  private escape(): string {
    const start = this.position
    const letter = this.text.charAt(start + 1)
    const simple = escapes.get(letter)
    if (simple !== undefined) {
      this.position += 2
      return simple
    }
    const length = letter === "u" ? 4 : letter === "U" ? 8 : 0
    const digits = this.text.slice(start + 2, start + 2 + length)
    const code = Number.parseInt(digits, 16)
    const isValid = /^[0-9A-Fa-f]+$/.test(digits) && digits.length === length && code <= 0x10ffff
    if (!isValid || (code >= 0xd800 && code <= 0xdfff)) {
      this.fail("Unknown escape. Write \\\\ for a backslash, or put the text in single quotes.")
    }
    this.position += 2 + length
    return String.fromCodePoint(code)
  }

  /** Refuses the control characters that TOML forbids in text and comments. */
  private checkCharacters(start: number, end: number): void {
    for (let index = start; index < end; index++) {
      const code = this.text.charCodeAt(index)
      if ((code < 0x20 && code !== 0x09) || code === 0x7f) {
        this.fail(
          "Control characters are not allowed here. In text, write them as \\u and four digits.",
          index,
        )
      }
    }
  }

  private skipSpaces(): void {
    while (this.text[this.position] === " " || this.text[this.position] === "\t") {
      this.position++
    }
  }

  /** Skips blanks, line ends and comments inside an array. */
  private skipLines(): void {
    for (;;) {
      this.skipSpaces()
      if (this.text[this.position] === "#") {
        this.comment()
      } else if (!this.newline()) {
        return
      }
    }
  }

  private newline(): boolean {
    const length = this.text.startsWith("\r\n", this.position) ? 2 : 1
    if (length === 1 && this.text[this.position] !== "\n") {
      return false
    }
    this.position += length
    return true
  }

  /** Reads the end of a line: blanks, a comment, and the line end or the end of the text. */
  private endLine(): void {
    this.skipSpaces()
    if (this.text[this.position] === "#") {
      this.comment()
    } else if (!this.newline() && this.position < this.text.length) {
      this.fail("Expected the end of the line.")
    }
  }

  private comment(): void {
    const end = this.lineEnd()
    const text = this.text.slice(this.position, end)
    this.checkCharacters(this.position, this.position + text.replace(/\r?\n$/, "").length)
    this.position = end
  }

  /** The position after the end of the current line. */
  private lineEnd(): number {
    const end = this.text.indexOf("\n", this.position)
    return end === -1 ? this.text.length : end + 1
  }

  private failAtEnd(reason: string, position: number): void {
    if (this.position >= this.text.length) {
      this.fail(reason, position)
    }
  }

  private fail(reason: string, position = this.position): never {
    const before = this.text.slice(0, position)
    const lineStart = before.lastIndexOf("\n") + 1
    const line = before.split("\n").length
    const column = Array.from(before.slice(lineStart)).length + 1
    throw new TomlError(reason, this.file, line, column)
  }
}

/** Tells whether a character ends a run of plain characters in a string. */
function isSpecial(character: string | undefined): boolean {
  return character === undefined || character === '"' || character === "\\" || character === "\n"
}
