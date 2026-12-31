// Runs a program in a terminal of its own and keeps what it writes, with the time of each byte.
import { spawn } from "node:child_process"
import xterm from "@xterm/headless"

/** What happened at a time, in seconds: `o` output, `i` a key that is shown, `m` a mark, `k` what was typed. */
export type CastEvent = [seconds: number, kind: "o" | "i" | "m" | "k", data: string]

export interface Size {
  columns: number
  rows: number
}

/** Bytes that arrive this close to each other are one drawing: a screen is never cut in two. */
const together = 4

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const quote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`

export interface Recording {
  events: CastEvent[]
  type: (text: string, shown?: string) => void
  mark: (name: string) => void
  /** Waits until a pattern is on the screen. */
  see: (pattern: RegExp) => Promise<void>
  /** Waits until nothing was written for that long. */
  quiet: (ms?: number) => Promise<void>
  sleep: (ms: number) => Promise<void>
  screen: () => string
  stop: () => void
}

export function record(
  command: readonly string[],
  { cwd, env, size }: { cwd: string; env: Record<string, string>; size: Size },
): Recording {
  const line = `stty cols ${size.columns} rows ${size.rows}; exec ${command.map(quote).join(" ")}`
  const script =
    process.platform === "darwin"
      ? `script -q /dev/null /bin/sh -c ${quote(line)}`
      : `script -qc ${quote(line)} /dev/null`
  // `cat` makes a pipe: the `script` of macOS refuses to read the socket that Node gives.
  const child = spawn("/bin/sh", ["-c", `cat | ${script}`], { cwd, env, detached: true })
  const started = performance.now()
  const events: CastEvent[] = []
  const now = () => Math.round(performance.now() - started) / 1000
  const terminal = new xterm.Terminal({
    cols: size.columns,
    rows: size.rows,
    allowProposedApi: true,
  })
  // The program asks the terminal what it can do: xterm answers.
  terminal.onData((data) => child.stdin.write(data))

  let pending: { at: number; chunks: Buffer[] } | null = null
  let last = performance.now()
  let timer: NodeJS.Timeout | undefined
  const flush = () => {
    if (pending !== null) {
      events.push([pending.at, "o", Buffer.concat(pending.chunks).toString("utf8")])
      pending = null
    }
  }
  child.stdout.on("data", (chunk: Buffer) => {
    last = performance.now()
    pending ??= { at: now(), chunks: [] }
    pending.chunks.push(chunk)
    terminal.write(chunk)
    clearTimeout(timer)
    timer = setTimeout(flush, together)
  })
  child.stdin.on("error", () => {})

  const screen = () => {
    const { active } = terminal.buffer
    return Array.from({ length: size.rows }, (_, row) =>
      (active.getLine(active.baseY + row)?.translateToString(true) ?? "").trimEnd(),
    ).join("\n")
  }
  return {
    events,
    screen,
    type: (text, shown) => {
      if (shown !== undefined) {
        events.push([now(), "i", shown])
      }
      events.push([now(), "k", text])
      child.stdin.write(text)
    },
    mark: (name) => {
      events.push([now(), "m", name])
    },
    sleep: pause,
    quiet: async (ms = 120) => {
      last = Math.max(last, performance.now())
      while (performance.now() - last < ms) {
        await pause(5)
      }
    },
    see: async (pattern) => {
      const limit = performance.now() + 8_000
      while (!pattern.test(screen())) {
        if (performance.now() > limit || child.exitCode !== null) {
          throw new Error(`The screen never showed ${pattern}:\n${screen()}`)
        }
        await pause(5)
      }
    },
    stop: () => {
      clearTimeout(timer)
      flush()
      events.sort((a, b) => a[0] - b[0])
      if (child.pid !== undefined) {
        process.kill(-child.pid, "SIGKILL")
      }
    },
  }
}
