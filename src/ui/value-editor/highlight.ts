// The colours of the values that are edited over the panels.
import type { SyntaxHighlighter, SyntaxSpan, SyntaxToken } from "../editor/highlight.ts"
import { nextPart } from "./json.ts"

/** The colours of JSON. A line is read alone, since a text in quotes cannot go on below it. */
export const jsonHighlighter: SyntaxHighlighter = {
  spans: (lines, line) => {
    const text = lines[line] ?? ""
    const spans: SyntaxSpan[] = []
    let part = nextPart(text, 0)
    while (part !== null) {
      const { kind, start, end } = part
      const next = nextPart(text, end)
      if (kind !== "mark") {
        const isName = next !== null && text.charAt(next.start) === ":"
        const syntax: SyntaxToken =
          kind === "string"
            ? isName
              ? "parameter"
              : "string"
            : /^[-\d]/.test(text.slice(start, start + 1))
              ? "number"
              : "keyword"
        spans.push({ start, end, syntax })
      }
      part = next
    }
    return spans
  },
}

/** Text in one colour. */
export const plainHighlighter: SyntaxHighlighter = { spans: () => [] }
