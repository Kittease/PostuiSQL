// Changes a TOML text by editing only the parts whose value changed.
import {
  formatInline,
  formatKey,
  formatListItem,
  formatSection,
  formatValue,
  isTable,
  isTableList,
} from "./format.ts"
import {
  type InlineNode,
  type Node,
  nodeValue,
  parseTomlTree,
  type Span,
  type TableArrayNode,
  type TableNode,
  TomlList,
  type TomlTable,
  type TomlValue,
  withoutMark,
} from "./parse.ts"

/** Part of an edit order: at the same place, new lines of a section come before new sections. */
type EditKind = "lines" | "section" | "remove" | "replace"

/**
 * Always created with its keys in the order kind, text, start, end, like the tokens of the fake
 * database: the native build gives one key order to all the objects with the same keys.
 */
interface Edit extends Span {
  kind: EditKind
  text: string
}

const editOrder: EditKind[] = ["lines", "section", "remove", "replace"]

/**
 * Returns `text` changed so that it holds the values of `next`, usually the result of `parseToml`
 * after a few assignments. Only what differs is rewritten: comments, order and spacing of the rest
 * stay as they are, and the text is returned as it was when nothing differs. An empty `text` gives
 * a new file.
 *
 * Removing a key or a table also removes the comments written directly above it. A list that gets
 * longer or shorter is rewritten without its inner comments.
 *
 * It throws a `TomlError` when `text` is not valid; `file` names it in the message.
 */
export function patchToml(text: string, next: TomlTable, file: string): string {
  const source = withoutMark(text)
  const mark = text.slice(0, text.length - source.length)
  const patch = new Patch(source)
  patch.table(parseTomlTree(source, file), next)
  return mark + patch.apply()
}

/**
 * Returns `text` with the `[[key]]` tables in another order, each with its comments. `order` holds
 * the positions of the tables, as they come: `[1, 0]` puts the second one first. A table that is not
 * in it stays where it is, and the others share the places that are left. The text is returned as it
 * was when `key` is not written as such tables.
 */
export function reorderTomlTables(
  text: string,
  key: string,
  order: readonly number[],
  file: string,
): string {
  const source = withoutMark(text)
  const mark = text.slice(0, text.length - source.length)
  const node = parseTomlTree(source, file).children.get(key)
  if (node?.kind !== "table-array") {
    return text
  }
  const spans = node.items.map((item) => extent(item) ?? { start: 0, end: 0 })
  let result = ""
  let position = 0
  for (const [index, place] of order.toSorted((a, b) => a - b).entries()) {
    const old = spans[place]
    const moved = spans[order[index] ?? place]
    if (old === undefined || moved === undefined) {
      return text
    }
    // The line ends belong to the place: the last table of a file can have none.
    const lineEnds = /[\r\n]*$/.exec(source.slice(old.start, old.end))?.[0] ?? ""
    const table = source.slice(moved.start, moved.end).replace(/[\r\n]+$/, "")
    result += source.slice(position, old.start) + table + lineEnds
    position = old.end
  }
  return mark + result + source.slice(position)
}

/**
 * Returns `text` with a key or a table renamed, keeping its place, its content and its comments.
 * `path` leads to it: `["profiles", "shop"]` renames `[profiles.shop]` and its sub-tables. It
 * throws when there is nothing at `path` or when the new name is taken.
 */
export function renameTomlKey(text: string, path: string[], name: string, file: string): string {
  const source = withoutMark(text)
  const mark = text.slice(0, text.length - source.length)
  const last = path[path.length - 1] ?? ""
  let parent: Node | InlineNode | undefined = parseTomlTree(source, file)
  for (const key of path.slice(0, -1)) {
    parent = childOf(parent, key)
  }
  if (parent?.kind === "pair") {
    parent = parent.value
  }
  if (childOf(parent, last) === undefined) {
    throw new Error(`${file} has no ${formatKey(path)} to rename.`)
  }
  if (name === last) {
    return text
  }
  if (childOf(parent, name) !== undefined) {
    throw new Error(`${file} already has ${formatKey([...path.slice(0, -1), name])}.`)
  }
  const spans =
    parent?.kind === "table" || parent?.kind === "inline-table" ? parent.names.get(last) : []
  let result = ""
  let position = 0
  for (const span of spans ?? []) {
    result += source.slice(position, span.start) + formatKey([name])
    position = span.end
  }
  return mark + result + source.slice(position)
}

function childOf(node: Node | InlineNode | undefined, key: string): Node | InlineNode | undefined {
  const table = node?.kind === "pair" ? node.value : node
  if (table?.kind === "table") {
    return table.children.get(key)
  }
  return table?.kind === "inline-table" ? table.children.get(key) : undefined
}

/** Tells whether two values are the same, whatever the order of the keys. */
function isSame(a: TomlValue | undefined, b: TomlValue | undefined): boolean {
  if (a instanceof TomlList && b instanceof TomlList) {
    const others = b.items
    return a.items.length === others.length && a.items.every((item, at) => isSame(item, others[at]))
  }
  if (isTable(a) && isTable(b)) {
    const keys = Object.keys(a)
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && isSame(a[key], b[key]))
    )
  }
  return a === b || (Number.isNaN(a) && Number.isNaN(b))
}

/** Tells whether a table has `key = value` lines of its own. */
function hasLines(table: TableNode): boolean {
  const children = [...table.children.values()]
  return children.some((child) => child.kind === "pair" || isDotted(child))
}

function isDotted(node: Node): boolean {
  return node.kind === "table" && node.origin === "dotted"
}

/** Where a table starts and ends, with all its sub-tables. */
function extent(table: TableNode): Span | undefined {
  let result = table.section
  for (const child of table.children.values()) {
    const tables =
      child.kind === "table-array" ? child.items : child.kind === "table" ? [child] : []
    for (const item of tables) {
      const span = extent(item)
      if (span !== undefined) {
        result = {
          start: Math.min(result?.start ?? span.start, span.start),
          end: Math.max(result?.end ?? span.end, span.end),
        }
      }
    }
  }
  return result
}

/** Collects the edits of a text, then applies them together. */
class Patch {
  private readonly text: string
  private readonly lineEnd: string
  private readonly edits: Edit[] = []

  constructor(text: string) {
    this.text = text
    this.lineEnd = text.includes("\r\n") ? "\r\n" : "\n"
  }

  /** Makes a table hold the values of `next`. */
  table(node: TableNode, next: TomlTable): void {
    const added: TomlTable = {}
    for (const [key, child] of node.children) {
      if (!Object.hasOwn(next, key)) {
        this.remove(child)
      }
    }
    for (const [key, value] of Object.entries(next)) {
      const child = node.children.get(key)
      if (child === undefined) {
        added[key] = value
      } else if (child.kind === "pair") {
        this.inline(child.value, value, true)
      } else if (child.kind === "table" && isTable(value)) {
        this.table(child, value)
      } else if (child.kind === "table-array" && isTableList(value)) {
        this.tableArray(child, value.items)
      } else {
        this.remove(child)
        added[key] = value
      }
    }
    this.add(node, added)
    if (Object.keys(next).length === 0 && node.children.size > 0) {
      this.keepEmpty(node)
    }
  }

  /** Writes the keys that a table does not have yet. */
  private add(node: TableNode, added: TomlTable): void {
    const lines: string[] = []
    const pairs: TomlTable = {}
    const end = node.origin === "root" ? this.text.length : (extent(node)?.end ?? 0)
    for (const [key, value] of Object.entries(added)) {
      const path = [...node.path, key]
      // The sub-tables of a dotted table cannot have a header, so they are written inline.
      if (node.origin !== "dotted" && isTable(value)) {
        this.insert("section", end, formatSection(path, value, this.lineEnd))
      } else if (node.origin !== "dotted" && isTableList(value)) {
        for (const item of value.items) {
          this.insertItem(end, path, item)
        }
      } else {
        pairs[key] = value
        const name = formatKey([...node.prefix, key])
        lines.push(`${name} = ${formatValue(value, this.lineEnd)}${this.lineEnd}`)
      }
    }
    if (lines.length === 0) {
      return
    }
    if (node.insertAt !== undefined) {
      // The first keys of a file that starts with a header go above it, with a line between them.
      const isFirst = node.origin === "root" && !hasLines(node) && node.insertAt < this.text.length
      this.insert("lines", node.insertAt, lines.join("") + (isFirst ? this.lineEnd : ""))
    } else {
      // Only the headers of its children mention this table: give it its own, above them.
      const start = extent(node)?.start ?? 0
      this.insert("section", start, formatSection(node.path, pairs, this.lineEnd))
    }
  }

  /** Keeps a table that has just lost everything that made it exist. */
  private keepEmpty(node: TableNode): void {
    if (node.origin === "implicit") {
      this.insert("section", extent(node)?.start ?? 0, formatSection(node.path, {}, this.lineEnd))
    } else if (node.origin === "dotted") {
      this.insert("lines", node.insertAt ?? 0, `${formatKey(node.prefix)} = {}${this.lineEnd}`)
    }
  }

  /** Makes `[[header]]` tables hold the values of `next`, matching the ones that did not change. */
  private tableArray(node: TableArrayNode, next: readonly TomlValue[]): void {
    const { items } = node
    const shortest = Math.min(items.length, next.length)
    const matches = (index: number, nextIndex: number) => {
      const item = items[index]
      return item !== undefined && isSame(nodeValue(item), next[nextIndex])
    }
    let before = 0
    while (before < shortest && matches(before, before)) {
      before++
    }
    let after = 0
    while (
      after < shortest - before &&
      matches(items.length - 1 - after, next.length - 1 - after)
    ) {
      after++
    }
    const changed = items.slice(before, items.length - after)
    const values = next.slice(before, next.length - after)
    changed.forEach((item, index) => {
      const value = values[index]
      if (isTable(value)) {
        this.table(item, value)
      } else {
        this.remove(item)
      }
    })
    const previous = items[before + changed.length - 1]
    const following = items[0]
    const position = previous ? extent(previous)?.end : following && extent(following)?.start
    for (const value of values.slice(changed.length)) {
      this.insertItem(position ?? 0, items[0]?.path ?? [], value)
    }
  }

  /**
   * Changes a value written after an equals sign, going as deep as possible. Returns false when
   * the value is a table without braces of its own, so that what holds it must be rewritten.
   */
  private inline(node: InlineNode, next: TomlValue, isPair = false): boolean {
    if (isSame(nodeValue(node), next)) {
      return true
    }
    const count = this.edits.length
    if (this.inlineChildren(node, next)) {
      return true
    }
    this.edits.length = count
    if (node.span === undefined) {
      return false
    }
    const { start, end } = node.span
    const isTall =
      next instanceof TomlList &&
      next.items.length > 0 &&
      this.text.slice(start, end).includes("\n")
    const text =
      isTall && isPair
        ? this.tallList(next.items)
        : isPair
          ? formatValue(next, this.lineEnd)
          : formatInline(next)
    this.edits.push({ kind: "replace", text, start, end })
    return true
  }

  /** Changes the values inside a list or an inline table. Returns false when it is not possible. */
  private inlineChildren(node: InlineNode, next: TomlValue): boolean {
    if (node.kind === "array" && next instanceof TomlList) {
      const items = next.items
      return (
        node.items.length === items.length &&
        node.items.every((item, index) => this.inline(item, items[index] ?? ""))
      )
    }
    if (node.kind === "inline-table" && isTable(next)) {
      const keys = Object.keys(next)
      return (
        keys.length === node.children.size &&
        keys.every((key) => {
          const child = node.children.get(key)
          return child !== undefined && this.inline(child, next[key] ?? "")
        })
      )
    }
    return false
  }

  /** Writes a list with one item per line, as it was before. */
  private tallList(items: readonly TomlValue[]): string {
    const lines = items.map((item) => `  ${formatInline(item)},`)
    return ["[", ...lines, "]"].join(this.lineEnd)
  }

  private remove(node: Node): void {
    if (node.kind === "pair") {
      this.edits.push({ kind: "remove", text: "", start: node.lines.start, end: node.lines.end })
    } else if (node.kind === "table-array") {
      for (const item of node.items) {
        this.remove(item)
      }
    } else {
      if (node.section !== undefined) {
        const { start, end } = node.section
        this.edits.push({ kind: "remove", text: "", start, end })
      }
      for (const child of node.children.values()) {
        this.remove(child)
      }
    }
  }

  private insertItem(position: number, path: string[], item: TomlValue): void {
    if (isTable(item)) {
      this.insert("section", position, formatListItem(path, item, this.lineEnd))
    }
  }

  private insert(kind: EditKind, position: number, text: string): void {
    this.edits.push({ kind, text, start: position, end: position })
  }

  /** Returns the text with every edit made. */
  apply(): string {
    if (this.edits.length === 0) {
      return this.text
    }
    // Sorting is stable: edits of the same kind at the same place keep their order.
    const edits = this.edits.toSorted(
      (a, b) => a.start - b.start || editOrder.indexOf(a.kind) - editOrder.indexOf(b.kind),
    )
    const { lineEnd, text } = this
    let result = ""
    let position = 0
    let previous: EditKind | undefined

    const keep = (end: number) => {
      if (end <= position) {
        return
      }
      let kept = text.slice(position, end)
      if (previous === "remove" && (result === "" || isBlankEnd(result))) {
        kept = kept.replace(/^(\r?\n)+/, "")
        if (kept === "") {
          position = end
          return
        }
      } else if (previous === "section" && !/^\r?\n/.test(kept)) {
        result += lineEnd
      }
      result += kept
      position = end
      previous = undefined
    }

    for (const edit of edits) {
      keep(edit.start)
      if (edit.kind === "lines" || edit.kind === "section") {
        if (result !== "" && !result.endsWith("\n")) {
          result += lineEnd
        }
        if (edit.kind === "section" && result !== "" && !isBlankEnd(result)) {
          result += lineEnd
        }
      }
      result += edit.text
      position = Math.max(position, edit.end)
      previous = edit.kind
    }
    keep(text.length)
    // Removing the last section must not leave the blank line that was above it.
    return previous === "remove" ? result.replace(/(\r?\n)(\r?\n)+$/, "$1") : result
  }
}

/** Tells whether a text ends with an empty line. */
function isBlankEnd(text: string): boolean {
  return /\n\r?\n$/.test(text.slice(-3))
}
