// Starts the process that owns a SQLite file, asks it things, and ends it.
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

/** The processes that run, for the end of this one. */
const running = new Set<ChildProcess>()
let endsWithUs = false

/** The ids of the processes that run, for the tests. */
export function runningOwners(): readonly number[] {
  return [...running].map((child) => child.pid ?? 0)
}

/** Ends the processes that are left, whatever they do, when this one ends without closing them. */
function endWithUs(): void {
  if (endsWithUs) {
    return
  }
  endsWithUs = true
  process.on("exit", () => {
    for (const child of running) {
      child.kill("SIGKILL")
    }
  })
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
    endWithUs()
    // It says everything in its answers: what it wrote would land in the middle of the interface.
    const child = fork(new URL("./owner.ts", import.meta.url), [], {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    })
    this.#child = child
    running.add(child)
    child.on("message", (answer: Answer) => {
      const waiting = this.#waiting
      this.#waiting = null
      waiting?.resolve(answer)
    })
    this.#gone = new Promise<void>((resolve) => {
      const end = () => {
        running.delete(child)
        this.#ended = true
        this.#fail()
        resolve()
      }
      child.on("exit", end)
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
