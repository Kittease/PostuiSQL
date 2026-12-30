// JSON as text: laid out for editing, written back in the fewest characters, and checked with the
// place of the first mistake. It is never turned into objects: numbers keep all their digits, and
// repeated keys stay.
import { visible } from "../../core/index.ts"

/** The most columns that the levels move to the right: a very deep value would be mostly spaces. */
const maxIndent = 80

/** A part of a JSON text: a bracket, a comma or a colon, a text in quotes, or anything else. */
export interface JsonPart {
  readonly kind: "mark" | "string" | "word"
  /** Its place in the text, as string indexes. */
  readonly start: number
  readonly end: number
}

/** The first mistake of a JSON text. */
export interface JsonProblem {
  /** Where it is, as a string index. It is the end of the text when something is missing there. */
  readonly offset: number
  /** A sentence for the user. */
  readonly message: string
}

function isSpace(character: string): boolean {
  return character === " " || character === "\n" || character === "\t" || character === "\r"
}

function isMark(character: string): boolean {
  return "{}[],:".includes(character)
}

/** Reads the part that starts at `from` or after it, or returns null at the end of the text. */
export function nextPart(text: string, from: number): JsonPart | null {
  let start = from
  while (start < text.length && isSpace(text.charAt(start))) {
    start++
  }
  if (start >= text.length) {
    return null
  }
  const first = text.charAt(start)
  let end = start + 1
  if (isMark(first)) {
    return { kind: "mark", start, end }
  }
  if (first === '"') {
    while (end < text.length) {
      const character = text.charAt(end)
      end += character === "\\" ? 2 : 1
      if (character === '"') {
        break
      }
    }
    return { kind: "string", start, end: Math.min(end, text.length) }
  }
  while (end < text.length) {
    const character = text.charAt(end)
    if (isSpace(character) || isMark(character) || character === '"') {
      break
    }
    end++
  }
  return { kind: "word", start, end }
}

/** Lays out a valid JSON text with one value on each line. Only the spaces between its parts change. */
export function prettyJson(text: string): string {
  const written: string[] = []
  let depth = 0
  const newLine = () => `\n${" ".repeat(Math.min(2 * depth, maxIndent))}`
  let part = nextPart(text, 0)
  while (part !== null) {
    const { kind, start, end } = part
    const shown = text.slice(start, end)
    let next = nextPart(text, end)
    if (kind !== "mark") {
      written.push(shown)
    } else if (shown === ":") {
      written.push(": ")
    } else if (shown === ",") {
      written.push(",", newLine())
    } else if (shown === "}" || shown === "]") {
      depth = Math.max(0, depth - 1)
      written.push(newLine(), shown)
    } else if (next !== null && "}]".includes(text.slice(next.start, next.end))) {
      // Nothing inside: both brackets stay together.
      written.push(shown, text.slice(next.start, next.end))
      next = nextPart(text, next.end)
    } else {
      depth++
      written.push(shown, newLine())
    }
    part = next
  }
  return written.join("")
}

/** Writes a valid JSON text without the spaces between its parts. */
export function compactJson(text: string): string {
  const written: string[] = []
  let part = nextPart(text, 0)
  while (part !== null) {
    written.push(text.slice(part.start, part.end))
    part = nextPart(text, part.end)
  }
  return written.join("")
}

const word = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/

function problemAt(offset: number, message: string): JsonProblem {
  return { offset, message }
}

/** Finds what is wrong inside a text in quotes. */
function stringProblem(text: string, { start, end }: JsonPart): JsonProblem | null {
  let at = start + 1
  while (at < end) {
    const character = text.charAt(at)
    if (character === '"') {
      return null
    }
    if (character === "\n" || character === "\r") {
      return problemAt(at, "This text has no closing quote. A line break inside is written \\n.")
    }
    if (character < " ") {
      return problemAt(at, `This character has to be written ${escapeOf(character)}.`)
    }
    if (character === "\\") {
      const escaped = text.charAt(at + 1)
      if (escaped === "u" && !/^[\da-fA-F]{4}$/.test(text.slice(at + 2, at + 6))) {
        return problemAt(at, "\\u needs four hexadecimal digits after it.")
      }
      if (escaped !== "" && !'"\\/bfnrtu'.includes(escaped)) {
        return problemAt(at, "A backslash inside a text is written \\\\.")
      }
      at += 2
    } else {
      at++
    }
  }
  return problemAt(text.length, "The last text has no closing quote.")
}

function escapeOf(character: string): string {
  return character === "\t" ? "\\t" : `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
}

/** What can come next while a JSON text is read. */
type Expected = "value" | "first-value" | "key" | "first-key" | "colon" | "separator"

function expectedMessage(expected: Expected, open: string): string {
  switch (expected) {
    case "key":
    case "first-key":
      return "A name in double quotes is needed here."
    case "colon":
      return "A colon is needed here, after the name."
    case "separator":
      return open === ""
        ? "Nothing can follow the end of the value."
        : `A comma or ${open === "{" ? "}" : "]"} is needed here.`
    default:
      return "A value is needed here."
  }
}

/**
 * Finds the first mistake of a text that should be JSON, or returns null. `JSON.parse` is not used:
 * where it says that a mistake is depends on what runs the program.
 */
export function jsonProblem(text: string): JsonProblem | null {
  /** The brackets that are not closed yet. A list, because recursion has a limit. */
  const open: JsonPart[] = []
  let expected: Expected = "value"
  let part = nextPart(text, 0)
  while (part !== null) {
    const { kind, start, end } = part
    const shown = text.slice(start, end)
    const bracket = open.at(-1)
    const around = bracket === undefined ? "" : text.charAt(bracket.start)
    const isValue: boolean = expected === "value" || expected === "first-value"
    const isKey: boolean = expected === "key" || expected === "first-key"
    const closes =
      (shown === "}" && around === "{" && (expected === "first-key" || expected === "separator")) ||
      (shown === "]" && around === "[" && (expected === "first-value" || expected === "separator"))
    if (kind === "mark" && closes) {
      open.pop()
      expected = "separator"
    } else if (kind === "mark" && isValue && (shown === "{" || shown === "[")) {
      open.push(part)
      expected = shown === "{" ? "first-key" : "first-value"
    } else if (shown === "," && expected === "separator" && around !== "") {
      expected = around === "{" ? "key" : "value"
    } else if (shown === ":" && expected === "colon") {
      expected = "value"
    } else if (kind === "string" && (isValue || isKey)) {
      const problem = stringProblem(text, part)
      if (problem !== null) {
        return problem
      }
      expected = isKey ? "colon" : "separator"
    } else if (kind === "word" && isValue) {
      if (!word.test(shown)) {
        const found = visible(shown.length > 20 ? `${shown.slice(0, 20)}…` : shown)
        return problemAt(start, `${found} is not JSON. Text goes in double quotes.`)
      }
      expected = "separator"
    } else {
      return problemAt(start, expectedMessage(expected, around))
    }
    part = nextPart(text, end)
  }
  const unclosed = open.at(-1)
  if (unclosed !== undefined) {
    const line = text.slice(0, unclosed.start).split("\n").length
    return problemAt(
      text.length,
      `The ${text.charAt(unclosed.start)} of line ${line} is not closed.`,
    )
  }
  return expected === "separator"
    ? null
    : problemAt(text.length, "There is no value. Write JSON, such as {} or null.")
}
