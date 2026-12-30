// The text of a PostgreSQL array, laid out for editing with one element on each line.
import type { Codec } from "../../pg/types/index.ts"

/** The most columns that the levels move to the right. */
const maxIndent = 80

/** Breaks the lines of an array around its elements, which are separated by `delimiter`. */
function layOut(text: string, delimiter: string): string {
  let written = ""
  let depth = 0
  let at = 0
  const newLine = () => `\n${" ".repeat(Math.min(2 * depth, maxIndent))}`
  while (at < text.length) {
    const start = at
    const character = text.charAt(at++)
    if (character === '"') {
      while (at < text.length && text.charAt(at) !== '"') {
        at += text.charAt(at) === "\\" ? 2 : 1
      }
      at++
      written += text.slice(start, at)
    } else if (character === "\\") {
      at++
      written += text.slice(start, at)
    } else if (character === "{" && text.charAt(at) === "}") {
      at++
      written += "{}"
    } else if (character === "{") {
      depth++
      written += character + newLine()
    } else if (character === "}") {
      depth = Math.max(0, depth - 1)
      written += newLine() + character
    } else {
      written += character === delimiter ? character + newLine() : character
    }
  }
  return written
}

/** The array as we write it, or null when the codec does not read the text. */
function encoded(codec: Codec, text: string): string | null {
  try {
    return codec.encode(text)
  } catch {
    return null
  }
}

/** Whether two texts are the same array, whatever the spaces around their elements. */
export function sameArray(codec: Codec, a: string, b: string): boolean {
  const array = encoded(codec, a)
  return array !== null && array === encoded(codec, b)
}

/**
 * Lays out an array with one element on each line. The text stays as it is when it is not an array,
 * or when that would change the elements.
 */
export function prettyArray(codec: Codec, text: string): string {
  // Only the arrays of `box` have semicolons between their elements, and commas inside.
  for (const delimiter of [",", ";"]) {
    const laidOut = layOut(text, delimiter)
    if (sameArray(codec, laidOut, text)) {
      return laidOut
    }
  }
  return text
}
