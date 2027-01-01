import type { ValueOutput } from "../core/type-registry.ts"
import { isNumber, isNumberText } from "./numbers.ts"
import type { Column, Row, RowWriter } from "./rows.ts"

/**
 * Writes one JSON array of objects, one object per line. NULL is `null`.
 *
 * Numbers keep every digit the server sent, booleans, arrays and JSON values become their JSON
 * counterpart, and any other type is a string. When two columns share a name, the later ones get
 * a suffix (`id`, `id_2`), because most readers keep only one of two equal keys.
 */
export function jsonWriter(columns: readonly Column[]): RowWriter {
  const object = objectWriter(columns)
  let first = true
  return {
    begin: () => "[",
    row(values) {
      const separator = first ? "" : ",\n"
      first = false
      return separator + object(values)
    },
    end: () => "]\n",
  }
}

/** Writes JSON Lines: one object per line, with the same values as `jsonWriter`. */
export function jsonLinesWriter(columns: readonly Column[]): RowWriter {
  const object = objectWriter(columns)
  return {
    begin: () => "",
    row: (values) => `${object(values)}\n`,
    end: () => "",
  }
}

function objectWriter(columns: readonly Column[]): (values: Row) => string {
  const keys = uniqueNames(columns.map((column) => column.name)).map((name) => JSON.stringify(name))
  return (values) => {
    const members = columns.map(
      (column, index) => `${keys[index]}:${toJson(values[index] ?? null, column)}`,
    )
    return `{${members.join(",")}}`
  }
}

function uniqueNames(names: readonly string[]): string[] {
  const taken = new Set(names)
  const used = new Set<string>()
  return names.map((name) => {
    let unique = name
    for (let count = 2; used.has(unique) || (unique !== name && taken.has(unique)); count++) {
      unique = `${name}_${count}`
    }
    used.add(unique)
    return unique
  })
}

function toJson(value: string | null, column: Column): string {
  if (value === null) {
    return "null"
  }
  return column.elements === null
    ? scalarToJson(value, column.output)
    : arrayToJson(value, column.elements)
}

function scalarToJson(value: string, output: ValueOutput): string {
  if (output === "boolean") {
    if (value === "t" || value === "true") {
      return "true"
    }
    // A boolean can be a small number for the server, which then holds more than two values.
    return isNumberText(value) ? value : "false"
  }
  if (isNumber(output) && isNumberText(value)) {
    return value
  }
  if (output === "json") {
    // Inside JSON strings line breaks are escaped, so the bare ones are only layout.
    return value.replace(/[\r\n]+/g, " ")
  }
  return JSON.stringify(value)
}

/** Translates an array in PostgreSQL text format, such as `{1,NULL}` or `{{"a b"},{c}}`. */
function arrayToJson(text: string, elements: ValueOutput): string {
  let json = ""
  // Unusual lower bounds come first, as in [0:1]={a,b}. JSON has no place for them.
  let at = text.startsWith("[") ? text.indexOf("=") + 1 : 0
  while (at < text.length) {
    const char = text.charAt(at)
    if (char === "{" || char === "}" || char === ",") {
      json += char === "{" ? "[" : char === "}" ? "]" : ","
      at++
    } else if (char === '"') {
      let element = ""
      at++
      while (at < text.length && text.charAt(at) !== '"') {
        if (text.charAt(at) === "\\") {
          at++
        }
        element += text.charAt(at)
        at++
      }
      at++
      json += scalarToJson(element, elements)
    } else {
      const start = at
      while (at < text.length && text.charAt(at) !== "," && text.charAt(at) !== "}") {
        at++
      }
      const element = text.slice(start, at)
      json += element === "NULL" ? "null" : scalarToJson(element, elements)
    }
  }
  return json
}
