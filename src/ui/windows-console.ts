// The console of Windows, for the native executable. The runtime of scriptc 0.6.0 is not enough
// there: arrows, Esc, function keys, the mouse and the letters that are not ASCII do not arrive, and it
// does not tell when the window changes size. Its source also starts a read that waits for a character
// on any event, such as a key going up. So this module calls the system itself, and never waits.
// `test/windows-console.int.test.ts` shows what arrives with it and without.
import { ConsoleRecords, recordSize } from "./console-records.ts"

// Bound by windows-console.ffi.json, which scripts/build.ts gives to scriptc for Windows only.
// Elsewhere, and with Node, they do not exist and a call throws. Bytes are passed as a pointer
// and a length: where the system expects no length, it is one argument too many, which the calling
// convention of Windows x64 ignores.
declare function winGetStdHandle(id: number): bigint
declare function winGetConsoleMode(handle: bigint, mode: Uint8Array): number
declare function winSetConsoleMode(handle: bigint, mode: number): number
declare function winGetNumberOfConsoleInputEvents(handle: bigint, count: Uint8Array): number
declare function winReadConsoleInput(handle: bigint, records: Uint8Array, count: Uint8Array): number

/** What is asked of the system. The functions that give a number give 0 when they fail. */
export interface ConsoleCalls {
  readonly handle: (id: number) => bigint
  readonly mode: (handle: bigint, mode: Uint8Array) => number
  readonly setMode: (handle: bigint, mode: number) => number
  readonly waiting: (handle: bigint, count: Uint8Array) => number
  /** Reads at most `records.length` records, of 20 bytes each: the memory goes on after the view. */
  readonly read: (handle: bigint, records: Uint8Array, count: Uint8Array) => number
}

const systemCalls: ConsoleCalls = {
  handle: (id) => winGetStdHandle(id),
  mode: (handle, mode) => winGetConsoleMode(handle, mode),
  setMode: (handle, mode) => winSetConsoleMode(handle, mode),
  waiting: (handle, count) => winGetNumberOfConsoleInputEvents(handle, count),
  read: (handle, records, count) => winReadConsoleInput(handle, records, count),
}

// STD_INPUT_HANDLE and STD_OUTPUT_HANDLE: -10 and -11.
const inputId = 0xfffffff6
const outputId = 0xfffffff5
/** ENABLE_VIRTUAL_TERMINAL_INPUT: arrows and the like come as escape sequences. */
const sequencesIn = 0x200
/** ENABLE_PROCESSED_OUTPUT and ENABLE_VIRTUAL_TERMINAL_PROCESSING: escape sequences are obeyed. */
const sequencesOut = 0x1 | 0x4
/** The most records read at once. */
const batch = 128

function number(bytes: Uint8Array): number {
  return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true)
}

/** The console that the program runs in. */
export class WindowsConsole {
  readonly #calls: ConsoleCalls
  readonly #input: bigint
  readonly #output: bigint
  readonly #decoder = new ConsoleRecords()
  readonly #memory = new Uint8Array(batch * recordSize)
  readonly #count = new Uint8Array(4)
  /** The mode that the output had, or null when it was not changed. */
  #outputMode: number | null = null

  constructor(calls: ConsoleCalls, input: bigint, output: bigint) {
    this.#calls = calls
    this.#input = input
    this.#output = output
  }

  /** Asks for every key. To call after the raw mode is set, which forgets it. */
  askForSequences(): void {
    if (this.#calls.mode(this.#input, this.#count) !== 0) {
      this.#calls.setMode(this.#input, number(this.#count) | sequencesIn)
    }
  }

  /** Makes the console obey escape sequences, until `restoreOutput`. */
  prepareOutput(): void {
    if (this.#outputMode === null && this.#calls.mode(this.#output, this.#count) !== 0) {
      this.#outputMode = number(this.#count)
      this.#calls.setMode(this.#output, this.#outputMode | sequencesOut)
    }
  }

  restoreOutput(): void {
    if (this.#outputMode !== null) {
      this.#calls.setMode(this.#output, this.#outputMode)
      this.#outputMode = null
    }
  }

  /** What was typed since the last call. It never waits. */
  read(): string {
    let text = ""
    while (this.#calls.waiting(this.#input, this.#count) !== 0) {
      const waiting = Math.min(number(this.#count), batch)
      if (
        waiting === 0 ||
        this.#calls.read(this.#input, this.#memory.subarray(0, waiting), this.#count) === 0
      ) {
        break
      }
      text += this.#decoder.read(this.#memory, number(this.#count))
    }
    return text
  }
}

/** The console, or null when the program is not a Windows executable running in one. */
export function openWindowsConsole(calls: ConsoleCalls = systemCalls): WindowsConsole | null {
  try {
    const input = calls.handle(inputId)
    const output = calls.handle(outputId)
    const mode = new Uint8Array(4)
    return calls.mode(input, mode) !== 0 && calls.mode(output, mode) !== 0
      ? new WindowsConsole(calls, input, output)
      : null
  } catch {
    // The functions of the system are not in this program.
    return null
  }
}

let current: WindowsConsole | null | undefined

/** The console of this program, looked for once. */
export function windowsConsole(): WindowsConsole | null {
  if (current === undefined) {
    current = process.platform === "win32" ? openWindowsConsole() : null
  }
  return current
}
