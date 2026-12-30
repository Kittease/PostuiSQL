/**
 * Characters that change the line around them instead of being drawn: control characters, line and
 * paragraph separators, and those that reverse the direction of what follows.
 */
const disruptive = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu

/** Shows control characters as escapes: sent to a terminal, they could move the cursor. */
export function visible(text: string): string {
  return text.replace(disruptive, (character) => {
    if (character === "\n") {
      return "\\n"
    }
    if (character === "\t") {
      return "\\t"
    }
    if (character === "\r") {
      return "\\r"
    }
    const code = (character.codePointAt(0) ?? 0).toString(16)
    return code.length > 2 ? `\\u${code}` : `\\x${code.padStart(2, "0")}`
  })
}

/** The same for a text of several lines, which stay lines and keep their tabs. */
export function visibleLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.split("\t").map(visible).join("\t"))
    .join("\n")
}
