// Reads text that the user names: a file, or what is sent to the program.
import { readFileSync } from "node:fs"
import type { TextFiles } from "../core/index.ts"

/** Reads the files of this computer. */
export function createTextFiles(): TextFiles {
  return {
    readText: async (path) => readTextFile(path),
  }
}

/** Reads a file, or gives null when it does not exist. Throws when it is not UTF-8 text. */
export function readTextFile(path: string): string | null {
  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch (error) {
    if (codeOf(error) === "ENOENT") {
      return null
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not read ${path}: ${reason}`, { cause: error })
  }
  return decode(bytes, path)
}

/** Reads stdin to its end. */
export function readStdinText(): string {
  let bytes: Buffer
  try {
    // Events would be the usual way, but in a native build they never end on /dev/null.
    bytes = readFileSync(0)
  } catch (error) {
    // What Windows answers when there is nothing to read.
    if (codeOf(error) !== "EOF") {
      throw error
    }
    return ""
  }
  return decode(bytes, "stdin")
}

/** Other encodings would change the text without a word. */
function decode(bytes: Buffer, source: string): string {
  const text = bytes.toString("utf8")
  if (!Buffer.from(text, "utf8").equals(bytes)) {
    throw new Error(`Could not read ${source}: it is not UTF-8 text. Convert it first.`)
  }
  return text.startsWith("\uFEFF") ? text.slice(1) : text
}

function codeOf(error: unknown): string | undefined {
  return error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined
}
