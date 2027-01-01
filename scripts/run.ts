import { type ChildProcess, spawn } from "node:child_process"

/** How a program ended. `status` is null when a signal ended it. */
export interface End {
  readonly status: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string
  readonly stderr: string
}

/** A program was given up, because it had not ended in the time it was given. */
export class GivenUpError extends Error {}

const signals: readonly NodeJS.Signals[] =
  process.platform === "win32" ? ["SIGINT", "SIGTERM"] : ["SIGINT", "SIGTERM", "SIGHUP"]

/** Sends a signal to a program, and to the programs that it started when it leads their group. */
function send(child: ChildProcess, signal: NodeJS.Signals, group: boolean): void {
  if (!group || child.pid === undefined) {
    child.kill(signal)
    return
  }
  try {
    process.kill(-child.pid, signal)
  } catch {
    // All of them have ended: their end is about to be told.
  }
}

/**
 * Starts a program and waits for its end. Rejects when it cannot start.
 *
 * @param options.stdio `inherit` shows what it prints, `pipe` returns it.
 * @param options.forwardSignals passes the signals that would end this process to the program, and
 * waits for its end. Otherwise the program goes on without this process.
 * @param options.limitMs ends the program, with those that it started, when it still runs after this
 * long, and rejects with a `GivenUpError`. It needs `forwardSignals`: the program is then in a group
 * of its own, which Ctrl+C in a terminal does not reach.
 */
export function run(
  command: string,
  args: readonly string[],
  options: {
    stdio: "inherit" | "pipe"
    env?: NodeJS.ProcessEnv
  } & (
    | { forwardSignals?: boolean; limitMs?: undefined }
    | { forwardSignals: true; limitMs: number }
  ),
): Promise<End> {
  const { stdio, env = process.env, forwardSignals = false, limitMs } = options
  // Windows has no such groups. There, what a program of Node started ends with it.
  const group = limitMs !== undefined && process.platform !== "win32"
  return new Promise((done, fail) => {
    const child = spawn(command, args, {
      stdio: stdio === "inherit" ? "inherit" : ["ignore", "pipe", "pipe"],
      env,
      detached: group,
    })
    const forward = (signal: NodeJS.Signals) => {
      send(child, signal, group)
    }
    let givenUp = false
    const timer =
      limitMs === undefined
        ? undefined
        : setTimeout(() => {
            givenUp = true
            // Not a signal that it can handle: it may be too stuck for that.
            send(child, "SIGKILL", group)
          }, limitMs)
    const stopWatching = () => {
      clearTimeout(timer)
      for (const signal of signals) {
        process.off(signal, forward)
      }
    }
    if (forwardSignals) {
      for (const signal of signals) {
        process.on(signal, forward)
      }
    }
    let stdout = ""
    let stderr = ""
    child.stdout?.setEncoding("utf8").on("data", (text: string) => {
      stdout += text
    })
    child.stderr?.setEncoding("utf8").on("data", (text: string) => {
      stderr += text
    })
    child.on("error", (error) => {
      stopWatching()
      fail(error)
    })
    child.on("close", (status, signal) => {
      stopWatching()
      if (givenUp) {
        const seconds = (limitMs ?? 0) / 1000
        const reason = `did not end in ${seconds} seconds, so it was given up: it seems to hang.`
        fail(new GivenUpError([reason, stdout, stderr].filter((text) => text !== "").join("\n")))
        return
      }
      done({ status, signal, stdout, stderr })
    })
  })
}
