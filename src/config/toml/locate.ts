import type { InlineNode, Node, Span, TableNode } from "./parse.ts"

/**
 * Returns the line, counted from 1, where a value is named. When only the start of `path` exists,
 * it is the line of the last name found: a missing key is reported on the table that lacks it.
 * Null when not even the first name exists.
 *
 * @param text the text that `tree` was read from.
 */
export function lineOfKey(text: string, tree: TableNode, path: string[]): number | null {
  let node: Node | InlineNode | undefined = tree
  let line: number | null = null
  for (const name of path) {
    const span = nameOf(node, name)
    if (span === undefined) {
      break
    }
    line = text.slice(0, span.start).split("\n").length
    node = childOf(node, name)
  }
  return line
}

// The two kinds of tables are read apart because scriptc cannot compile a union of maps.

function nameOf(node: Node | InlineNode | undefined, name: string): Span | undefined {
  const table = node?.kind === "pair" ? node.value : node
  if (table?.kind === "table") {
    return table.names.get(name)?.[0]
  }
  return table?.kind === "inline-table" ? table.names.get(name)?.[0] : undefined
}

function childOf(node: Node | InlineNode | undefined, name: string): Node | InlineNode | undefined {
  const table = node?.kind === "pair" ? node.value : node
  if (table?.kind === "table") {
    return table.children.get(name)
  }
  return table?.kind === "inline-table" ? table.children.get(name) : undefined
}
