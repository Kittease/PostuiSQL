// The standard streams, for an app that leaves the terminal and takes it again. tui does not remove
// the listeners it adds to `process.stdin` and `process.stdout`, but it does with streams it is
// given. The native build copies `process.stdout` when it is passed as another type, and the copy
// keeps the size the terminal had, so these objects read it from the real one each time.
import { writeSync } from "node:fs"
import type { TerminalInput, TerminalOutput } from "tui"
import { type WindowsConsole, windowsConsole } from "./windows-console.ts"

/** How often the console of Windows is asked for keys: a frame at 60 frames a second is 16 ms. */
const keyInterval = 10
/** How often the console of Windows is asked for its size, in milliseconds. */
const sizeInterval = 100

const controlH = 0x08
const escapeByte = 0x1b
const erase = 0x7f

/**
 * The bytes of a key, with the one of Backspace in place of the one of Ctrl+H. Some terminals send
 * the second for both keys, and so does the console of Windows to a program that does not ask it for
 * sequences. The rest of a paste, which can have any byte, stays as it is.
 */
export function backspaceIn(chunk: Uint8Array): Uint8Array {
  const start = chunk[0] === escapeByte ? 1 : 0
  const keys = chunk.subarray(start)
  if (keys.length === 0 || keys.some((byte) => byte !== controlH)) {
    return chunk
  }
  const changed = new Uint8Array(chunk.length).fill(erase)
  if (start === 1) {
    changed[0] = escapeByte
  }
  return changed
}

/**
 * The keyboard: `process.stdin`, with one listener however many times an app starts. The native
 * executable reads the console of Windows itself: see `windows-console.ts`.
 */
export class StandardInput implements TerminalInput {
  readonly #typing: () => boolean
  readonly #console: WindowsConsole | null
  #listener: ((chunk: Uint8Array) => void) | null = null
  #watched = false
  #timer: ReturnType<typeof setInterval> | null = null

  /** @param typing whether a text takes the keys: Ctrl+H is then Backspace, as in a shell. */
  constructor(typing: () => boolean, console: WindowsConsole | null = windowsConsole()) {
    this.#typing = typing
    this.#console = console
  }

  get isTTY(): boolean {
    return process.stdin.isTTY === true
  }

  setRawMode(on: boolean): void {
    process.stdin.setRawMode(on)
    if (on) {
      this.#console?.askForSequences()
    } else {
      this.#console?.restoreOutput()
    }
  }

  on(_event: "data", listener: (chunk: Uint8Array) => void): void {
    this.#listener = listener
    if (!this.#watched && this.#console === null) {
      this.#watched = true
      process.stdin.on("data", (chunk: Buffer) => this.#deliver(chunk))
    }
  }

  #deliver(chunk: Uint8Array): void {
    this.#listener?.(this.#typing() ? backspaceIn(chunk) : chunk)
  }

  off(): void {
    this.#listener = null
  }

  write(bytes: string | Uint8Array): void {
    writeSync(process.stdin.fd, typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes))
  }

  resume(): void {
    const console = this.#console
    if (console === null) {
      process.stdin.resume()
    } else if (this.#timer === null) {
      this.#timer = setInterval(() => {
        const text = console.read()
        if (text !== "") {
          this.#deliver(new TextEncoder().encode(text))
        }
      }, keyInterval)
    }
  }

  pause(): void {
    if (this.#console === null) {
      process.stdin.pause()
    } else if (this.#timer !== null) {
      clearInterval(this.#timer)
      this.#timer = null
    }
  }
}

/** The screen: `process.stdout`, with one listener however many times an app starts. */
export class StandardOutput implements TerminalOutput {
  readonly #console: WindowsConsole | null
  #listener: (() => void) | null = null
  #watched = false
  #timer: ReturnType<typeof setInterval> | null = null

  constructor(console: WindowsConsole | null = windowsConsole()) {
    this.#console = console
  }

  get isTTY(): boolean {
    return process.stdout.isTTY === true
  }

  get columns(): number {
    return process.stdout.columns
  }

  get rows(): number {
    return process.stdout.rows
  }

  write(bytes: Uint8Array | string): void {
    this.#console?.prepareOutput()
    process.stdout.write(bytes)
  }

  on(_event: "resize", listener: () => void): void {
    this.#listener = listener
    if (this.#console !== null) {
      this.#watchSize()
    } else if (!this.#watched) {
      this.#watched = true
      process.stdout.on("resize", () => this.#listener?.())
    }
  }

  off(): void {
    this.#listener = null
    if (this.#timer !== null) {
      clearInterval(this.#timer)
      this.#timer = null
    }
  }

  /** Compares the size with the last one: nothing tells the native executable on Windows. */
  #watchSize(): void {
    if (this.#timer !== null) {
      return
    }
    let columns = this.columns
    let rows = this.rows
    this.#timer = setInterval(() => {
      if (this.columns !== columns || this.rows !== rows) {
        columns = this.columns
        rows = this.rows
        this.#listener?.()
      }
    }, sizeInterval)
  }
}
