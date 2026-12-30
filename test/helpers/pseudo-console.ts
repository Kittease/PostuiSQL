// Runs a program in a pseudo console of Windows, and types in it as Windows Terminal does.
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { Screen } from "./screen.ts"

const script = fileURLToPath(new URL("pseudo-console.ps1", import.meta.url))

/** A key as Windows knows it. */
export interface WindowsKey {
  /** Its virtual-key code. */
  readonly code: number
  /** Its scan code. */
  readonly scan: number
  /** The UTF-16 code of its character, or 0. */
  readonly unit?: number
  /** The keys held with it: 8 is Ctrl, 16 is Shift, 256 is a key such as an arrow. */
  readonly held?: number
}

/**
 * What Windows Terminal writes to a console for one key going down then up, with those held with
 * it, once the console has asked for this form with `CSI ? 9001 h`.
 */
export function pressed({ code, scan, unit = 0, held = 0 }: WindowsKey): string {
  const event = (key: number, place: number, character: number, down: 0 | 1, state: number) =>
    `\x1b[${key};${place};${character};${down};${state};1_`
  const control = (held & 8) !== 0
  const shift = (held & 16) !== 0
  return [
    control ? event(0x11, 0x1d, 0, 1, 8) : "",
    shift ? event(0x10, 0x2a, 0, 1, 16) : "",
    event(code, scan, unit, 1, held),
    event(code, scan, unit, 0, held),
    shift ? event(0x10, 0x2a, 0, 0, 0) : "",
    control ? event(0x11, 0x1d, 0, 0, 0) : "",
  ].join("")
}

/** A program that runs in a pseudo console. */
export interface ConsoleProgram {
  readonly screen: Screen
  /** Everything the console wrote. */
  readonly raw: () => string
  readonly type: (text: string) => void
  readonly resize: (columns: number, rows: number) => void
  /** Waits until the screen matches, and gives false when it does not in time or has ended. */
  readonly shows: (pattern: RegExp, milliseconds?: number) => Promise<boolean>
  /** Its exit code, or null when it was stopped. */
  readonly ended: Promise<number | null>
  readonly stop: () => void
}

/** Starts a program. `command` is a whole command line, with its quotes. */
export function openPseudoConsole(
  command: string,
  options: {
    readonly columns: number
    readonly rows: number
    readonly env: NodeJS.ProcessEnv
  },
): ConsoleProgram {
  const { columns, rows, env } = options
  const root = process.env.SystemRoot ?? "C:\\Windows"
  const child = spawn(
    `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
    {
      env: {
        ...env,
        PSEUDO_CONSOLE_COMMAND: command,
        PSEUDO_CONSOLE_COLUMNS: String(columns),
        PSEUDO_CONSOLE_ROWS: String(rows),
      },
    },
  )
  const order = (line: string) => child.stdin.write(`${line}\n`)
  const type = (text: string) => order(`w ${Buffer.from(text, "utf8").toString("base64")}`)
  const screen = new Screen(columns, rows, type)
  const decoder = new TextDecoder()
  let raw = ""
  let errors = ""
  let rest = ""
  let status: number | null = null
  let running = true
  child.stdout.setEncoding("latin1").on("data", (chunk: string) => {
    const lines = (rest + chunk).split(/\r?\n/)
    rest = lines.pop() ?? ""
    for (const line of lines) {
      if (line.startsWith("o ")) {
        const text = decoder.decode(Buffer.from(line.slice(2), "base64"), { stream: true })
        raw += text
        screen.write(text)
      } else if (line.startsWith("x ")) {
        status = Number(line.slice(2))
      }
    }
  })
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    errors += chunk
  })
  // The program may end while something is typed.
  child.stdin.on("error", () => {})
  const ended = new Promise<number | null>((resolve, reject) => {
    child.on("error", reject)
    child.on("close", () => {
      running = false
      if (status === null && errors !== "") {
        reject(new Error(`The pseudo console failed: ${errors}`))
      } else {
        resolve(status)
      }
    })
  })
  // A test may fail before it waits for the end.
  ended.catch(() => {})
  return {
    screen,
    raw: () => raw,
    type,
    resize: (width, height) => {
      screen.resize(width, height)
      order(`r ${width} ${height}`)
    },
    shows: async (pattern, milliseconds = 60_000) => {
      const limit = Date.now() + milliseconds
      while (!pattern.test(screen.text())) {
        if (!running || Date.now() > limit) {
          return false
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 20))
      }
      return true
    },
    ended,
    stop: () => child.kill(),
  }
}
