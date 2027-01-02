// Reads and writes the text format of COPY, which the server writes faster than the rows of a query
// and reads faster than the parameters of an INSERT.
import type { Row, Value } from "../core/result.ts"

/** What follows a backslash and does not stand for itself. */
const escapes: ReadonlyMap<string, string> = new Map([
  ["b", "\b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["v", "\v"],
])

/**
 * The rows of a piece of `CopyOut`, for a copy in the text format with its usual signs: a tab
 * between values, `\N` for NULL. Values are the same text as in the rows of a query.
 */
export function rowsOfCopy(piece: Buffer): Row[] {
  const lines = piece.toString("utf8").split("\n")
  // Each row ends with a line break, and those of the values are escaped.
  lines.pop()
  return lines.map((line): Row => {
    const isEscaped = line.includes("\\")
    const values: Value[] = []
    for (const text of line.split("\t")) {
      values.push(isEscaped ? unescaped(text) : text)
    }
    return values
  })
}

/** The line of a row in the data of a `COPY ... FROM STDIN` that has the same format. */
export function lineOfCopy(row: Row): string {
  return `${row.map(escaped).join("\t")}\n`
}

function escaped(value: Value): string {
  if (value === null) {
    return "\\N"
  }
  return /[\\\n\r\t]/.test(value)
    ? value
        .replaceAll("\\", "\\\\")
        .replaceAll("\n", "\\n")
        .replaceAll("\r", "\\r")
        .replaceAll("\t", "\\t")
    : value
}

function unescaped(text: string): Value {
  if (text === "\\N") {
    return null
  }
  return text.includes("\\")
    ? text.replace(/\\(.)/gs, (_, sign: string) => escapes.get(sign) ?? sign)
    : text
}
