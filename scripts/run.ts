import { spawn } from "node:child_process"

/** How a program ended. `status` is null when a signal ended it. */
export interface End {
  readonly status: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string
  readonly stderr: string
}

const signals: readonly NodeJS.Signals[] =
  process.platform === "win32" ? ["SIGINT", "SIGTERM"] : ["SIGINT", "SIGTERM", "SIGHUP"]

/**
 * Starts a program and waits for its end. Rejects when it cannot start.
 *
 * @param options.stdio `inherit` shows what it prints, `pipe` returns it.
 * @param options.forwardSignals passes the signals that would end this process to the program, and
 * waits for its end. Otherwise the program goes on without this process.
 */
export function run(
  command: string,
  args: readonly string[],
  options: {
    stdio: "inherit" | "pipe"
    env?: NodeJS.ProcessEnv
    forwardSignals?: boolean
  },
): Promise<End> {
  const { stdio, env = process.env, forwardSignals = false } = options
  return new Promise((done, fail) => {
    const child = spawn(command, args, {
      stdio: stdio === "inherit" ? "inherit" : ["ignore", "pipe", "pipe"],
      env,
    })
    const forward = (signal: NodeJS.Signals) => {
      child.kill(signal)
    }
    const stopForwarding = () => {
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
      stopForwarding()
      fail(error)
    })
    child.on("close", (status, signal) => {
      stopForwarding()
      done({ status, signal, stdout, stderr })
    })
  })
}
