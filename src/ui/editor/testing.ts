// Drives an editor in tests with the bytes a terminal sends.
import { createKeyReader } from "tui"
import { type Position, TextBuffer } from "./buffer.ts"
import { Vim, type VimOptions, type VimResult } from "./vim.ts"

/** The byte of the Escape key. */
export const esc = "\x1b"

/** A position, in fewer characters. */
export function at(line: number, column: number): Position {
  return { line, column }
}

/** An editor in normal mode with the default keys. */
export function editorAt(text: string, cursor: Position = at(0, 0), options?: VimOptions): Vim {
  const buffer = new TextBuffer(text)
  buffer.moveTo(cursor)
  return new Vim(buffer, undefined, options)
}

/** Sends the bytes of some keys, as a terminal does, and returns what became of each. */
export function press(vim: Vim, bytes: string): VimResult[] {
  // A read of its own for each Escape: with a letter after it, it would be Alt and that letter.
  const chunks = bytes.split(new RegExp(`(?<=${esc})(?!\\[)`))
  return chunks.flatMap((chunk) =>
    createKeyReader({ escapeDelay: 0 })
      .read(chunk)
      .map((key) => vim.handle(key)),
  )
}

/** The text that each unhandled result gives back. */
export function unhandledText(results: readonly VimResult[]): string[] {
  return results.flatMap((result) =>
    result.type === "unhandled" ? [result.keys.map((key) => key.text || key.name).join("")] : [],
  )
}
