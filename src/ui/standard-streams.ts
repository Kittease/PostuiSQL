// The standard streams, for an app that leaves the terminal and takes it again. tui does not remove
// the listeners it adds to `process.stdin` and `process.stdout`, but it does with streams it is
// given. The native build copies `process.stdout` when it is passed as another type, and the copy
// keeps the size the terminal had, so these objects read it from the real one each time.
import { writeSync } from "node:fs"
import type { TerminalInput, TerminalOutput } from "tui"

/** The keyboard: `process.stdin`, with one listener however many times an app starts. */
export class StandardInput implements TerminalInput {
  #listener: ((chunk: Uint8Array) => void) | null = null
  #watched = false

  get isTTY(): boolean {
    return process.stdin.isTTY === true
  }

  setRawMode(on: boolean): void {
    process.stdin.setRawMode(on)
  }

  on(_event: "data", listener: (chunk: Uint8Array) => void): void {
    this.#listener = listener
    if (!this.#watched) {
      this.#watched = true
      process.stdin.on("data", (chunk: Buffer) => this.#listener?.(chunk))
    }
  }

  off(): void {
    this.#listener = null
  }

  write(bytes: string | Uint8Array): void {
    writeSync(process.stdin.fd, typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes))
  }

  resume(): void {
    process.stdin.resume()
  }

  pause(): void {
    process.stdin.pause()
  }
}

/** The screen: `process.stdout`, with one listener however many times an app starts. */
export class StandardOutput implements TerminalOutput {
  #listener: (() => void) | null = null
  #watched = false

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
    process.stdout.write(bytes)
  }

  on(_event: "resize", listener: () => void): void {
    this.#listener = listener
    if (!this.#watched) {
      this.#watched = true
      process.stdout.on("resize", () => this.#listener?.())
    }
  }

  off(): void {
    this.#listener = null
  }
}
