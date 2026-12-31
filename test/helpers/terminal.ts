// Runs a program in a terminal of its own, with the `script` command of macOS and Linux.
import { spawn, spawnSync } from "node:child_process"

/** Why a test that needs a terminal is skipped, or false. */
export const withoutTerminal =
  process.platform === "win32"
    ? "Windows has no command that opens a terminal"
    : spawnSync("/bin/sh", ["-c", "command -v script"]).status === 0
      ? false
      : "the script command, which opens a terminal, is not installed"

/** A program running in a terminal of 160x50. */
export interface TerminalProgram {
  /** Everything it wrote since it started, without the escape sequences: not a screen. */
  output: () => string
  /** The lines of a program that only prints, once it has ended, as a pipe would give them. */
  printed: () => string
  /** Waits until what it wrote matches. Rejects when it ends before, or after a minute. */
  waitFor: (pattern: RegExp) => Promise<void>
  type: (text: string) => void
  /** Resolves with its exit code, or null when it was stopped. */
  ended: Promise<number | null>
}

/** The sequences that move the cursor, change the colors or ask the terminal something. */
const escapes = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?<>=]*[A-Za-z]`, "g")

function quote(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`
}

/** Starts a program in a terminal. It is stopped after two minutes. */
export function runInTerminal(
  command: readonly string[],
  options: { cwd: string; env: Record<string, string | undefined> },
): TerminalProgram {
  const line = `stty cols 160 rows 50; ${command.map(quote).join(" ")}; echo "[ended $?]"`
  const script =
    process.platform === "darwin"
      ? `script -q /dev/null /bin/sh -c ${quote(line)}`
      : `script -qc ${quote(line)} /dev/null`
  // `cat` makes a pipe: what Node gives is a socket, which the `script` of macOS refuses to read.
  const child = spawn("/bin/sh", ["-c", `cat | ${script}`], {
    cwd: options.cwd,
    env: { ...options.env, SHELL: "/bin/sh", TERM: "xterm-256color" },
    // A group of its own, so that all of it can be stopped.
    detached: true,
  })
  const stop = () => {
    if (child.pid !== undefined) {
      process.kill(-child.pid, "SIGKILL")
    }
  }
  const timer = setTimeout(stop, 120_000)
  let output = ""
  let running = true
  const written = () => output.replace(escapes, "")
  const read = (chunk: string) => {
    output += chunk
    if (/\[ended \d+\]/.test(output)) {
      // `cat` waits for more until then.
      child.stdin.end()
    }
  }
  child.stdout.setEncoding("utf8").on("data", read)
  child.stderr.setEncoding("utf8").on("data", read)
  // The program may end while something is typed.
  child.stdin.on("error", () => {})
  const ended = new Promise<number | null>((resolve, reject) => {
    child.on("error", reject)
    child.on("close", () => {
      running = false
      clearTimeout(timer)
      const status = /\[ended (\d+)\]/.exec(output)?.[1]
      resolve(status === undefined ? null : Number(status))
    })
  })
  return {
    output: written,
    // After the end come the exit code, and what the terminal echoes when its input closes.
    printed: () =>
      written()
        .replaceAll("\r\n", "\n")
        .replace(/\[ended \d+\][\s\S]*$/, ""),
    waitFor: async (pattern) => {
      const limit = Date.now() + 60_000
      while (!pattern.test(written())) {
        if (!running || Date.now() > limit) {
          if (running) {
            stop()
          }
          throw new Error(`The terminal never showed ${pattern}: ${JSON.stringify(written())}`)
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 20))
      }
    },
    type: (text) => {
      child.stdin.write(text)
    },
    ended,
  }
}
