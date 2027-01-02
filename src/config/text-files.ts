// Reads text that the user names: a file, or what is sent to the program.
import { closeSync, readFileSync } from "node:fs"
import type { FileReader, TextFiles } from "../core/index.ts"
import { openToRead, readInto } from "./disk.ts"

/** How many bytes of a long file are read at a time. */
const partBytes = 256 * 1024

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
    throw unreadable(path, error)
  }
  return withoutMark(decode(bytes, path))
}

/** Opens a file to read it in parts, as `FileService.openReader` describes. */
export function openTextReader(path: string): FileReader | null {
  let file: number
  try {
    file = openToRead(path)
  } catch (error) {
    if (codeOf(error) === "ENOENT") {
      return null
    }
    throw unreadable(path, error)
  }
  const bytes = Buffer.alloc(partBytes)
  let position = 0
  /** How many bytes at the start of `bytes` are those of a character that is not read to its end. */
  let kept = 0
  let isOpen = true

  function readPart(): string | null {
    let count: number
    try {
      count = readInto(file, bytes, kept, position)
    } catch (error) {
      throw unreadable(path, error)
    }
    const filled = kept + count
    if (filled === 0) {
      return null
    }
    const isFirst = position === 0
    position += count
    const whole = count === 0 ? filled : wholeCharacters(bytes, filled)
    const text = decode(bytes.subarray(0, whole), path)
    bytes.copyWithin(0, whole, filled)
    kept = filled - whole
    return isFirst ? withoutMark(text) : text
  }

  return {
    read: async () => {
      // A long file would otherwise stop the whole program until its end.
      await new Promise<void>((resolve) => {
        setImmediate(resolve)
      })
      return isOpen ? readPart() : null
    },
    close: async () => {
      if (isOpen) {
        isOpen = false
        closeSync(file)
      }
    },
  }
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
  return withoutMark(decode(bytes, "stdin"))
}

/** Other encodings would change the text without a word. */
function decode(bytes: Buffer, source: string): string {
  const text = bytes.toString("utf8")
  if (!Buffer.from(text, "utf8").equals(bytes)) {
    throw new Error(`Could not read ${source}: it is not UTF-8 text. Convert it first.`)
  }
  return text
}

/** Drops the byte order mark that some programs write at the start of a file. */
function withoutMark(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text
}

/** How many of the first `length` bytes are whole characters, when only the last one can be cut. */
function wholeCharacters(bytes: Buffer, length: number): number {
  for (let start = length - 1; start >= 0 && start >= length - 3; start--) {
    const byte = bytes[start] ?? 0
    // The bytes after the first one of a character all start with the bits 10.
    if ((byte & 0xc0) !== 0x80) {
      const size = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1
      return length - start < size ? start : length
    }
  }
  return length
}

function unreadable(path: string, error: unknown): Error {
  const reason = error instanceof Error ? error.message : String(error)
  return new Error(`Could not read ${path}: ${reason}`, { cause: error })
}

function codeOf(error: unknown): string | undefined {
  return error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined
}
