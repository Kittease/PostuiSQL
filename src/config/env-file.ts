// Reads one variable of a `.env` file. What the file says of the others is not kept.

/** What a `.env` file says of a variable. */
export type EnvVariable =
  | { readonly kind: "missing" }
  | { readonly kind: "found"; readonly value: string }
  | {
      readonly kind: "wrong"
      /** From 1. */
      readonly line: number
      /** The end of a sentence that starts with the line. It never has the value. */
      readonly reason: string
    }

const assignment = /^\s*(?:export\s+)?([\w.-]+)\s*(.*)$/
/** What may follow a quoted value. */
const afterQuote = /^\s*(#.*)?$/

/**
 * Reads a variable from lines such as `KEY=value`, `KEY="value"` or `export KEY='value' # comment`.
 * The last one counts, and an empty value counts as none. A value in single quotes is taken as it is;
 * any other one that needs another variable, as `${USER}` does, is wrong.
 */
export function readEnvVariable(text: string, name: string): EnvVariable {
  const lines = text.split(/\r\n|\n|\r/)
  let found: EnvVariable = { kind: "missing" }
  for (let at = 0; at < lines.length; at++) {
    const [, key = "", rest = ""] = assignment.exec(lines[at] ?? "") ?? []
    if (key !== name) {
      at = rest.startsWith("=") ? endOfValue(lines, at, rest.slice(1).trimStart()) : at
    } else if (rest.startsWith("=")) {
      found = readValue(rest.slice(1).trim(), at + 1)
    } else if (rest !== "" && !rest.startsWith("#")) {
      // Not `export KEY` alone, which a shell accepts.
      found = { kind: "wrong", line: at + 1, reason: `has no "=" after ${name}` }
    }
  }
  return found
}

function readValue(text: string, line: number): EnvVariable {
  const wrong = (reason: string): EnvVariable => ({ kind: "wrong", line, reason })
  const quote = quoteOf(text)
  let value: string
  if (quote === "") {
    value = text.replace(/(^|\s+)#.*$/, "")
  } else {
    const end = closingQuote(text, quote, 1)
    if (end < 0) {
      return wrong("has a quote that is not closed")
    }
    if (!afterQuote.test(text.slice(end + 1))) {
      return wrong("has text after the closing quote")
    }
    value = text.slice(1, end)
  }
  if (quote !== "'" && /(^|[^\\])\$\{/.test(value)) {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is what the file has.
    return wrong("uses another variable with ${...}, which PostuiSQL does not read")
  }
  if (quote === '"') {
    value = value.replace(/\\(["\\$])/g, "$1")
  }
  return value === "" ? { kind: "missing" } : { kind: "found", value }
}

/** The quote a value starts with, or an empty text. */
function quoteOf(text: string): string {
  const first = text.charAt(0)
  return first === '"' || first === "'" ? first : ""
}

/** The place of the quote that ends a value, or -1. A backslash protects one in double quotes. */
function closingQuote(text: string, quote: string, from: number): number {
  for (let at = from; at < text.length; at++) {
    const char = text.charAt(at)
    if (char === quote) {
      return at
    }
    if (char === "\\" && quote === '"') {
      at++
    }
  }
  return -1
}

/**
 * The last line of a value, which can have several in quotes, such as a private key. A quote that
 * nothing closes is a part of a value on one line.
 */
function endOfValue(lines: readonly string[], start: number, first: string): number {
  const quote = quoteOf(first)
  if (quote === "") {
    return start
  }
  let text = first
  let from = 1
  for (let at = start; at < lines.length; at++) {
    if (at > start) {
      text = lines[at] ?? ""
      from = 0
    }
    const end = closingQuote(text, quote, from)
    if (end >= 0) {
      return afterQuote.test(text.slice(end + 1)) ? at : start
    }
  }
  return start
}
