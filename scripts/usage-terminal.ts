// A terminal in memory where `record-usage.ts` works with PostuiSQL.
import { spawn } from "node:child_process"
import { Screen } from "../test/helpers/screen.ts"

/** How long the program can stay silent before what it was asked is taken as done. */
const quietMs = 120

/** It only catches a hang: an instrumented program is slow, and the machine is shared. */
const limitMs = 20_000

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** The app in a terminal of its own. */
export interface Terminal {
  /** Presses keys one after the other, then waits until the screen has stopped changing. */
  readonly press: (keys: string) => Promise<void>
  /** Gives a text at once, as the terminal does when it is pasted. */
  readonly paste: (text: string) => Promise<void>
  /** Waits until the screen matches. Throws an error with the screen when it never does. */
  readonly shows: (pattern: RegExp) => Promise<void>
  /** Waits for the end of the program. Throws when it is not a success. */
  readonly end: () => Promise<void>
  readonly stop: () => void
}

/**
 * Starts a program in a terminal of this size, with the `script` command of macOS and Linux.
 *
 * @param options.log is given each screen, after the keys that led to it.
 */
export function openTerminal(
  command: readonly string[],
  options: {
    cwd: string
    env: NodeJS.ProcessEnv
    columns: number
    rows: number
    log?: (text: string) => void
  },
): Terminal {
  const { cwd, env, columns, rows, log = () => {} } = options
  const words = command.map((word) => `'${word}'`).join(" ")
  const line = `stty cols ${columns} rows ${rows}; exec ${words}`
  const script =
    process.platform === "darwin"
      ? ["-q", "/dev/null", "/bin/sh", "-c", line]
      : ["-qec", line, "/dev/null"]
  // `cat` makes a pipe: what Node gives is a socket, which the `script` of macOS refuses to read.
  const child = spawn("/bin/sh", ["-c", 'cat | script "$@"', "sh", ...script], {
    cwd,
    env,
    // A group of its own, so that all of it can be stopped.
    detached: true,
    stdio: ["pipe", "pipe", "inherit"],
  })
  // The program may end while something is typed.
  child.stdin.on("error", () => {})
  const screen = new Screen(columns, rows, (answer) => child.stdin.write(answer))
  let wroteAt = performance.now()
  let status: number | null | undefined
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    wroteAt = performance.now()
    screen.write(text)
  })
  child.on("exit", (code) => {
    status = code
  })

  async function until(what: string, ready: () => boolean): Promise<void> {
    const end = performance.now() + limitMs
    while (!ready()) {
      if (status !== undefined || performance.now() > end) {
        const how =
          status === undefined
            ? `after ${limitMs / 1000} s`
            : `before the program ended (${status})`
        throw new Error(`No ${what} ${how}. The screen shows:\n${screen.text()}`)
      }
      await pause(10)
    }
  }

  async function settle(): Promise<void> {
    wroteAt = performance.now()
    // A program that works turns a spinner.
    await until("pause", () => performance.now() - wroteAt >= quietMs)
  }

  return {
    press: async (keys) => {
      for (const key of keys) {
        child.stdin.write(key)
        if (key === "\x1b") {
          // A key that follows it at once would be one pressed with Alt.
          await settle()
        }
        // So that each key has its frame, as when someone types.
        await pause(4)
      }
      await settle()
      log(`${JSON.stringify(keys)}\n${screen.text()}\n`)
    },
    paste: async (text) => {
      child.stdin.write(`\x1b[200~${text}\x1b[201~`)
      await settle()
    },
    shows: (pattern) => until(`${pattern}`, () => pattern.test(screen.text())),
    end: async () => {
      // `cat` waits for more until then.
      const limit = performance.now() + limitMs
      await pause(500)
      child.stdin.end()
      while (status === undefined && performance.now() < limit) {
        await pause(10)
      }
      if (status !== 0) {
        throw new Error(`The program ended with ${status}. The screen shows:\n${screen.text()}`)
      }
    },
    stop: () => {
      if (child.pid !== undefined && status === undefined) {
        process.kill(-child.pid, "SIGKILL")
      }
    },
  }
}
