import { bareKey, TomlList, type TomlTable, type TomlValue } from "./parse.ts"

const shortEscapes = new Map([
  ["\n", "\\n"],
  ["\r", "\\r"],
  ["\t", "\\t"],
])

/** Tells whether a value is a table: neither a list nor a string, number or boolean. */
export function isTable(value: TomlValue | undefined): value is TomlTable {
  return typeof value === "object" && !(value instanceof TomlList)
}

/**
 * Tells whether a value is written as `[[header]]` tables: a list that only holds tables. The type
 * does not say so, because scriptc cannot compile a `TomlTable[]`: check each item with `isTable`.
 */
export function isTableList(value: TomlValue | undefined): value is TomlList {
  return (
    value instanceof TomlList &&
    value.items.length > 0 &&
    value.items.every((item) => isTable(item))
  )
}

/** Writes a name, in quotes when it needs them. */
export function formatKey(path: string[]): string {
  return path.map((name) => (bareKey.test(name) ? name : formatString(name))).join(".")
}

/** Writes a value on one line. */
export function formatInline(value: TomlValue): string {
  if (typeof value === "string") {
    return formatString(value)
  }
  if (typeof value === "number") {
    return formatNumber(value)
  }
  if (typeof value === "boolean") {
    return String(value)
  }
  if (value instanceof TomlList) {
    return `[${value.items.map((item) => formatInline(item)).join(", ")}]`
  }
  const pairs = Object.entries(value).map(
    ([key, item]) => `${formatKey([key])} = ${formatInline(item)}`,
  )
  return pairs.length === 0 ? "{}" : `{ ${pairs.join(", ")} }`
}

/** Writes the value of a `key = value` line. Text of several lines, such as SQL, keeps them. */
export function formatValue(value: TomlValue, lineEnd: string): string {
  if (typeof value !== "string" || !value.includes("\n")) {
    return formatInline(value)
  }
  // Quotes are fine inside the text, except three in a row or one that touches the closing ones.
  const text = escapeText(value, "\n\t").replace(/"$/, '\\"').replaceAll('"""', '""\\"')
  return `"""${lineEnd}${text.replaceAll("\n", lineEnd)}"""`
}

/** Writes a `[header]` table with everything in it, without a blank line around it. */
export function formatSection(path: string[], table: TomlTable, lineEnd: string): string {
  return formatTables(path, table, `[${formatKey(path)}]`, lineEnd).join(lineEnd)
}

/** Writes one `[[header]]` table with everything in it, without a blank line around it. */
export function formatListItem(path: string[], table: TomlTable, lineEnd: string): string {
  return formatTables(path, table, `[[${formatKey(path)}]]`, lineEnd).join(lineEnd)
}

/** Returns the sections of a table. Each one ends with a line end. */
function formatTables(path: string[], table: TomlTable, header: string, lineEnd: string): string[] {
  const lines = [header]
  const sections: string[] = []
  for (const [key, value] of Object.entries(table)) {
    const child = [...path, key]
    if (isTable(value)) {
      sections.push(...formatTables(child, value, `[${formatKey(child)}]`, lineEnd))
    } else if (isTableList(value)) {
      for (const item of value.items) {
        if (isTable(item)) {
          sections.push(...formatTables(child, item, `[[${formatKey(child)}]]`, lineEnd))
        }
      }
    } else {
      lines.push(`${formatKey([key])} = ${formatValue(value, lineEnd)}`)
    }
  }
  // `[a.b]` is enough to create `a`, but each item of a list needs its own header.
  const isImplied = lines.length === 1 && sections.length > 0 && !header.startsWith("[[")
  return isImplied ? sections : [lines.join(lineEnd) + lineEnd, ...sections]
}

function formatNumber(value: number): string {
  if (Number.isNaN(value)) {
    return "nan"
  }
  if (!Number.isFinite(value)) {
    return value > 0 ? "inf" : "-inf"
  }
  const text = String(value)
  // A whole number beyond the exact range is only valid as a float.
  return Number.isInteger(value) && !Number.isSafeInteger(value) && !text.includes("e")
    ? `${text}.0`
    : text
}

function formatString(value: string): string {
  return `"${escapeText(value, "").replaceAll('"', '\\"')}"`
}

/** Escapes backslashes and the control characters that are not in `kept`. */
function escapeText(value: string, kept: string): string {
  let text = ""
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (character === "\\") {
      text += "\\\\"
    } else if ((code >= 0x20 && code !== 0x7f) || kept.includes(character)) {
      text += character
    } else {
      text += shortEscapes.get(character) ?? `\\u${code.toString(16).padStart(4, "0")}`
    }
  }
  return text
}
