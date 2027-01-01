// A SQLite file that is open in its own process, until that process ends.
import type { RequestOptions } from "../../core/connection.ts"
import { ConnectionError } from "../../core/errors.ts"
import type { Row, Value } from "../../core/result.ts"
import { changesSession } from "./command.ts"
import type {
  FileOptions,
  ListedStatement,
  ListOutcome,
  Outcome,
  RowPage,
  RunOptions,
} from "./database-file.ts"
import { openingError, statementError, stoppedError } from "./errors.ts"
import type { Answer, Question } from "./owner.ts"
import { OwnerProcess } from "./owner-process.ts"

/** A longer delay would overflow the timer, which then fires at once. */
const maxTimeoutMs = 2 ** 31 - 1

/** One statement of a text, once it ran. */
export interface Ran {
  /** Null when there was no statement left in the text. */
  readonly outcome: Outcome | null
  /** Where it ends in the text. */
  readonly end: number
  /** Its first rows. */
  readonly page: RowPage
}

/** A list, once it ran. */
export interface RanList {
  readonly list: ListOutcome
  /** The first rows of its statements, one statement after the other. */
  readonly page: RowPage
}

/** Does `work`, and calls `stop` when the signal or the time limit of `options` says so. */
async function stoppable<T>(
  { signal, timeoutMs = 0 }: RequestOptions,
  stop: (timeoutMs: number | null) => void,
  work: () => Promise<T>,
): Promise<T> {
  const abort = () => stop(null)
  const timer =
    timeoutMs > 0 ? setTimeout(() => stop(timeoutMs), Math.min(timeoutMs, maxTimeoutMs)) : undefined
  signal?.addEventListener("abort", abort)
  try {
    return await work()
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", abort)
  }
}

/**
 * Starts a process that opens a file. Rejects with a `ConnectionError` that says why it cannot, or
 * with a `RefusedError` when the file could not be kept read-only. It then leaves neither a process
 * nor an open file.
 */
export async function openSession(file: FileOptions, options: RequestOptions): Promise<Session> {
  if (options.signal?.aborted) {
    throw stoppedError(null, [])
  }
  const owner = new OwnerProcess()
  const stop = (timeoutMs: number | null) => {
    void owner.end(
      timeoutMs === null
        ? stoppedError(null, [])
        : new ConnectionError("timeout", `The file could not be opened in ${timeoutMs} ms.`),
    )
  }
  const { readOnly, lockTimeoutMs } = file
  const answer = await stoppable(options, stop, () =>
    owner.ask({ kind: "open", file: file.file, readOnly, lockTimeoutMs }),
  )
  if (answer.failure !== null) {
    const error = openingError(answer.failure, file.file, lockTimeoutMs)
    await owner.close(error)
    throw error
  }
  return new Session(owner, answer.version, lockTimeoutMs)
}

function answered(list: ListOutcome | null): ListOutcome {
  if (list === null) {
    throw new ConnectionError("protocol", "The process that reads the file gave no answer.")
  }
  return list
}

/** A file that is open. Ending it is the only way to stop a statement. */
export class Session {
  /** The version of SQLite. */
  readonly version: string
  readonly #owner: OwnerProcess
  readonly #lockTimeoutMs: number
  #inTransaction = false
  /** Whether it holds something that lasts as long as it: a temporary table, a setting. */
  #isChanged = false
  #isWorking = false
  /** Whether the transaction is one of `Connection.transaction`, whose caller knows that it ended. */
  isOurTransaction = false

  constructor(owner: OwnerProcess, version: string, lockTimeoutMs: number) {
    this.#owner = owner
    this.version = version
    this.#lockTimeoutMs = lockTimeoutMs
  }

  /** Whether a transaction is open, or was when the session ended. */
  get inTransaction(): boolean {
    return this.#inTransaction
  }

  /** Whether its process is gone, or about to be. */
  get ended(): boolean {
    return this.#owner.ended
  }

  /** What the user loses when the session ends, as sentences. */
  get losses(): readonly string[] {
    const losses: string[] = []
    if (this.#inTransaction && !this.isOurTransaction) {
      losses.push("The open transaction was undone: nothing that it changed was saved.")
    }
    if (this.#isChanged) {
      losses.push(
        "What the session held is gone: temporary tables, attached files, settings made with PRAGMA.",
      )
    }
    return losses
  }

  /** Does `work`, which asks things, within the limits of `options`. `cancel` stops it too. */
  async within<T>(options: RequestOptions, work: () => Promise<T>): Promise<T> {
    if (options.signal?.aborted) {
      throw stoppedError(null, [])
    }
    this.#isWorking = true
    try {
      return await stoppable(options, (timeoutMs) => void this.#stop(timeoutMs), work)
    } finally {
      this.#isWorking = false
    }
  }

  /** Ends the session when it is working. Resolves when its process is gone. */
  async cancel(): Promise<void> {
    if (this.#isWorking) {
      await this.#stop(null)
    }
  }

  /** Runs the next statement of a text. */
  async run(sql: string, params: readonly Value[], options: RunOptions): Promise<Ran> {
    const { outcome, end, page } = await this.#ask({ kind: "run", sql, params, options })
    if (outcome !== null && changesSession(sql.slice(options.from, end), outcome.command)) {
      this.#isChanged = true
    }
    return { outcome, end, page }
  }

  /** Runs statements in a transaction of their own. */
  async runList(statements: readonly ListedStatement[]): Promise<RanList> {
    const { list, page } = await this.#ask({ kind: "list", statements })
    return { list: answered(list), page }
  }

  /** Runs a statement once for each row of values, as `DatabaseFile.runForRows` describes. */
  async runForRows(
    sql: string,
    rows: readonly Row[],
    paramTypes: readonly number[],
  ): Promise<ListOutcome> {
    return answered((await this.#ask({ kind: "rows", sql, rows, paramTypes })).list)
  }

  /** The next rows of what ran last. */
  async nextPage(): Promise<RowPage> {
    return (await this.#ask({ kind: "more" })).page
  }

  /** Every row of what ran last, from its first page on. */
  async allRows(first: RowPage): Promise<readonly Row[]> {
    const rows = [...first.rows]
    let { more } = first
    while (more) {
      const page = await this.nextPage()
      for (const row of page.rows) {
        rows.push(row)
      }
      more = page.more
    }
    return rows
  }

  /** Forgets the rows that are left. */
  async dropRows(): Promise<void> {
    await this.#ask({ kind: "drop" })
  }

  /**
   * Closes the file and ends the process. A statement that runs is stopped.
   *
   * @returns whether one was, so that its changes may still have to be undone in the file.
   */
  async close(reason: Error): Promise<boolean> {
    const wasBusy = this.#owner.busy
    await this.#owner.close(reason)
    return wasBusy
  }

  #stop(timeoutMs: number | null): Promise<void> {
    return this.#owner.end(stoppedError(timeoutMs, this.losses))
  }

  async #ask(question: Question): Promise<Answer> {
    const answer = await this.#owner.ask(question)
    this.#inTransaction = answer.inTransaction
    if (answer.failure !== null) {
      throw statementError(answer.failure, this.#lockTimeoutMs)
    }
    return answer
  }
}
