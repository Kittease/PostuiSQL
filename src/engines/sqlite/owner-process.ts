// Starts the process that owns a SQLite file, asks it things, and ends it.
// biome-ignore lint/style/noRestrictedImports: `fork` starts this program again, by its full path.
import { type ChildProcess, fork } from "node:child_process"
import { ConnectionError } from "../../core/errors.ts"
import type { Answer, Question } from "./owner.ts"

/**
 * How often the program wakes up while it waits. With scriptc 0.6.0 on macOS, the native program can
 * miss the end of a child, and then sleeps until its next timer.
 */
const answerWakeMs = 250
const endWakeMs = 5

/** How long the process has to close its file before it is ended. */
const closeLimitMs = 2000

/**
 * How long a signal that ended the process has to reach this one too. `Ctrl+C` in a terminal goes to
 * both, and nothing says which one it reaches first.
 */
const signalDelayMs = 250

/** The status of a program that `Ctrl+C` ended on Windows, which has no signals to tell it. */
const windowsCtrlC = 3_221_225_786

/** The processes that run, for the end of this one. */
const running = new Set<ChildProcess>()
let endsWithUs = false

/** The ids of the processes that run, for the tests. */
export function runningOwners(): readonly number[] {
  return [...running].map((child) => child.pid ?? 0)
}

/** Ends the processes that are left, whatever they do. */
function endAll(): void {
  for (const child of running) {
    child.kill("SIGKILL")
  }
}

/**
 * What stops a program that does not listen to it, without an `exit` event. Windows only has `Ctrl+C`
 * of these, and scriptc refuses to listen to SIGHUP there. When it closes a console, or for
 * `Ctrl+Break`, Windows ends every program of the console itself.
 */
const endingSignals: readonly NodeJS.Signals[] =
  process.platform === "win32" ? ["SIGINT"] : ["SIGHUP", "SIGINT", "SIGTERM"]

/** The signal that ended a process, when it is one that also stops this one. */
function endingSignalOf(
  status: number | null,
  signal: NodeJS.Signals | null,
): NodeJS.Signals | null {
  if (process.platform === "win32" && status === windowsCtrlC) {
    return "SIGINT"
  }
  return endingSignals.find((ending) => ending === signal) ?? null
}

function onSignal(signal: NodeJS.Signals): void {
  if (process.listenerCount(signal) > 1) {
    // Someone else decides, as the interface does. If this process ends, `exit` follows.
    return
  }
  endAll()
  process.off(signal, onSignal)
  process.kill(process.pid, signal)
}

/** Remembers a process that started, so that it ends with this one. */
function keep(child: ChildProcess): void {
  if (!endsWithUs) {
    endsWithUs = true
    process.on("exit", endAll)
  }
  // First, so that nothing that fails below leaves a process that nobody ends.
  running.add(child)
  if (running.size === 1) {
    for (const signal of endingSignals) {
      process.on(signal, onSignal)
    }
  }
}

/** Forgets a process that ended. Without any, signals have their usual effect again. */
function forget(child: ChildProcess): void {
  if (running.delete(child) && running.size === 0) {
    for (const signal of endingSignals) {
      process.off(signal, onSignal)
    }
  }
}

/** Who waits for the answer. */
interface Waiting {
  readonly resolve: (answer: Answer) => void
  readonly reject: (error: Error) => void
}

/** A process that owns a file. It starts at once, and answers one question at a time. */
export class OwnerProcess {
  readonly #child: ChildProcess
  /** Settles when the process is gone, and its file closed. */
  readonly #gone: Promise<void>
  #ended = false
  #waiting: Waiting | null = null
  /** What its callers are told once it is gone. */
  #reason: Error = new ConnectionError(
    "lost",
    "The process that reads the file stopped by itself. Try again: the file is then opened again.",
  )

  constructor() {
    // It says everything in its answers: what it wrote would land in the middle of the interface.
    const child = fork(new URL("./owner.ts", import.meta.url), [], {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    })
    this.#child = child
    keep(child)
    child.on("message", (answer: Answer) => {
      const waiting = this.#waiting
      this.#waiting = null
      waiting?.resolve(answer)
    })
    this.#gone = new Promise<void>((resolve) => {
      const end = () => {
        forget(child)
        this.#ended = true
        this.#fail()
        resolve()
      }
      child.on("exit", (status: number | null, signal: NodeJS.Signals | null) => {
        const stoppedBy = this.#ended ? null : endingSignalOf(status, signal)
        if (stoppedBy === null) {
          end()
          return
        }
        // The same signal may be about to stop this process, which must then say nothing. To forget the
        // child now would also lose a signal that arrived and that `onSignal` was not told yet.
        this.#ended = true
        this.#reason = new ConnectionError(
          "lost",
          `The process that reads the file was stopped by ${stoppedBy}. Try again: the file is then opened again.`,
        )
        setTimeout(() => setImmediate(end), signalDelayMs)
      })
      child.on("error", (error: Error) => {
        // Also when a message cannot be sent, as the process is gone: `exit` then follows.
        if (child.pid === undefined) {
          this.#reason = new ConnectionError(
            "unreachable",
            `The process that reads the file could not start: ${error.message}.`,
          )
          end()
        }
      })
    })
  }

  /** Whether the process is gone, or about to be. */
  get ended(): boolean {
    return this.#ended
  }

  /** Whether a question has no answer yet. */
  get busy(): boolean {
    return this.#waiting !== null
  }

  /** Asks the process something. Rejects when it ends before it answers, with the reason of `end`. */
  async ask(question: Question): Promise<Answer> {
    const waker = setInterval(() => {}, answerWakeMs)
    try {
      return await new Promise<Answer>((resolve, reject) => {
        if (this.#ended) {
          reject(this.#reason)
          return
        }
        this.#waiting = { resolve, reject }
        this.#child.send(question)
      })
    } finally {
      clearInterval(waker)
    }
  }

  /** Ends the process at once, whatever it does. Resolves when it is gone. */
  async end(reason: Error): Promise<void> {
    if (!this.#ended) {
      this.#reason = reason
      this.#ended = true
      this.#child.kill("SIGKILL")
    }
    await this.#untilGone()
  }

  /** Lets the process close its file, and resolves when it is gone. Nothing may be asked any more. */
  async close(reason: Error): Promise<void> {
    if (this.#ended || this.busy) {
      await this.end(reason)
      return
    }
    this.#reason = reason
    this.#ended = true
    const timer = setTimeout(() => this.#child.kill("SIGKILL"), closeLimitMs)
    try {
      this.#child.send({ kind: "close" } satisfies Question)
      await this.#untilGone()
    } finally {
      clearTimeout(timer)
    }
  }

  async #untilGone(): Promise<void> {
    const waker = setInterval(() => {}, endWakeMs)
    try {
      await this.#gone
    } finally {
      clearInterval(waker)
    }
  }

  #fail(): void {
    const waiting = this.#waiting
    this.#waiting = null
    waiting?.reject(this.#reason)
  }
}
