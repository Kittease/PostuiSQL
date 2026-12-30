import { spawn } from "node:child_process"

/** What a finished system tool left behind. `status` is null when it was stopped by a signal. */
export type ToolResult = {
  status: number | null
  stdout: string
  stderr: string
}

/** Why a tool gave no result: it is not installed, or it did not finish in time. */
export type ToolFailure = "not-found" | "timeout"

/** Raised when a tool could not be run to its end. Its message never holds input or output. */
export class ToolError extends Error {
  failure: ToolFailure

  constructor(failure: ToolFailure, command: string) {
    super(
      failure === "timeout"
        ? `${command} did not answer in time.`
        : `${command} could not be started.`,
    )
    this.name = "ToolError"
    this.failure = failure
  }
}

/** Runs a system tool with the given text on its standard input. */
export type ToolRunner = (command: string, args: string[], input: string) => Promise<ToolResult>

/** Long enough for a person to type a password in a dialog opened by the keychain. */
const defaultTimeout = 60_000

/**
 * How often the program wakes up while a tool runs. With scriptc 0.6.0 on macOS, the native build
 * can miss the end of a tool, more often on a busy machine. It then sleeps until the next timer,
 * which was the time limit, and only notices the end when it wakes up.
 */
const wakeInterval = 50

/** Runs a system tool without a shell and without blocking the interface while it works. */
export function runTool(
  command: string,
  args: string[],
  input: string,
  timeout: number = defaultTimeout,
): Promise<ToolResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    const timer = setTimeout(() => {
      child.kill()
      reject(new ToolError("timeout", command))
    }, timeout)

    // Not stopped by the time limit: the end of the killed tool can be missed too.
    const waker = setInterval(() => {}, wakeInterval)

    child.stdout.on("data", (chunk: Buffer) => {
      stdout.push(chunk)
    })
    child.stderr.on("data", (chunk: Buffer) => {
      stderr.push(chunk)
    })
    // A tool may exit before reading its input; its exit code says what went wrong.
    child.stdin.on("error", () => {})
    child.on("error", () => {
      clearTimeout(timer)
      clearInterval(waker)
      reject(new ToolError("not-found", command))
    })
    child.on("close", (status: number | null) => {
      clearTimeout(timer)
      clearInterval(waker)
      resolve({
        status,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      })
    })
    child.stdin.end(input)
  })
}
