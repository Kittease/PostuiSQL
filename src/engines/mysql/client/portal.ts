// Reads the rows of a statement in pages. Those of a query wait on the server, in a cursor that only
// reads; those of any other statement, such as SHOW or CALL, all come at once and are kept here.
import {
  ConnectionError,
  cancelledError,
  type Field,
  type Notice,
  type Portal,
  type PortalPage,
  RefusedError,
  type RequestOptions,
  type Row,
  type Value,
} from "../../../core/index.ts"
import { Turns } from "../../../core/turns.ts"
import type { Statement } from "../../../sql/statements.ts"
import { toField } from "./origins.ts"
import { commandOf, mainResult } from "./results.ts"
import type { Session } from "./session.ts"
import { type Activity, type Cursor, startStatement } from "./statement.ts"

/** The protocol counts rows on 32 bits. */
const maxRows = 2 ** 31 - 1

/** Does one request during the turn of the portal, within the limits of its options. */
export type RunRequest = (options: RequestOptions, work: () => Promise<void>) => Promise<void>

/** A statement whose rows are read a page at a time. */
export class ServerPortal implements Portal {
  /** Settles when the connection is free for another statement. */
  readonly released: Promise<void>
  readonly #session: Session
  readonly #activity: Activity
  readonly #run: RunRequest
  readonly #stop: () => Promise<void>
  readonly #turns = new Turns()
  #release = () => {}
  #statement: Statement | null = null
  #fields: readonly Field[] = []
  #command: string | null = null
  #cursor: Cursor | null = null
  /** The rows that the server sent and that were not asked for yet, from `#at` on. */
  #kept: readonly Row[] = []
  #at = 0
  /** How many rows were given. */
  #count = 0
  #isReading = false
  #isOver = false
  #failure: Error | null = null
  /** Whether the caller knows the failure. */
  #isReported = false

  /** @param stop asks the server to stop what `run` is doing. */
  constructor(session: Session, activity: Activity, run: RunRequest, stop: () => Promise<void>) {
    this.#session = session
    this.#activity = activity
    this.#run = run
    this.#stop = stop
    this.released = new Promise<void>((resolve) => {
      this.#release = resolve
    })
  }

  get fields(): readonly Field[] {
    return this.#fields
  }

  get command(): string | null {
    return this.#command
  }

  /** Runs the statement. It must be the turn of the portal on the connection, until `released`. */
  async open(
    statement: Statement | null,
    values: readonly Value[],
    options: RequestOptions,
    onNotice: ((notice: Notice) => void) | undefined,
  ): Promise<void> {
    this.#statement = statement
    if (statement === null) {
      this.#finish("")
      return
    }
    await this.#work(options, async () => {
      const started = await startStatement(
        this.#session,
        this.#activity,
        statement,
        values,
        "waiting",
      )
      for (const notice of started.notices) {
        onNotice?.(notice)
      }
      const { columns, rows, affectedRows } = mainResult(started.results)
      this.#fields = columns.map(toField)
      this.#cursor = started.cursor
      this.#kept = rows
      if (columns.length === 0) {
        this.#finish(commandOf(statement, affectedRows))
      }
    })
  }

  async fetch(limit: number, options: RequestOptions = {}): Promise<PortalPage> {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RefusedError(`A page cannot have ${limit} rows. Ask for a whole number, 1 or more.`)
    }
    const endTurn = await this.#turns.take()
    try {
      if (this.#failure !== null) {
        this.#isReported = true
        throw this.#failure
      }
      if (this.#isOver) {
        return { rows: [], done: true }
      }
      let rows: readonly Row[] = []
      await this.#work(options, async () => {
        rows = await this.#read(Math.min(limit, maxRows))
      })
      return { rows, done: this.#isOver }
    } finally {
      endTurn()
    }
  }

  async close(): Promise<void> {
    if (this.#isReading) {
      // The page that is being read rejects, and tells what goes wrong.
      try {
        await this.#stop()
      } catch {
        // The server could not be asked: the page is read to its end.
      }
      const endTurn = await this.#turns.take()
      endTurn()
    }
    this.#finish(null)
    const failure = this.#failure
    if (failure === null || this.#isReported) {
      return
    }
    this.#isReported = true
    if (!(failure instanceof ConnectionError && failure.problem === "closed")) {
      throw failure
    }
  }

  /** Ends the portal when the connection is gone, which the next call tells. */
  drop(): void {
    if (this.#isOver) {
      return
    }
    try {
      this.#session.channel.checkOpen()
    } catch (error) {
      this.#failure = toError(error)
    }
    this.#finish(null)
  }

  async #read(limit: number): Promise<readonly Row[]> {
    const cursor = this.#cursor
    let rows: readonly Row[]
    let isLast: boolean
    if (cursor === null) {
      rows = this.#kept.slice(this.#at, this.#at + limit)
      this.#at += rows.length
      isLast = this.#at >= this.#kept.length
    } else {
      const page = await this.#session.fetch(cursor.id, cursor.columns, limit)
      if (this.#activity.isStopping) {
        throw cancelledError()
      }
      rows = page.rows
      isLast = page.isLast
    }
    this.#count += rows.length
    if (isLast && this.#statement !== null) {
      this.#finish(commandOf(this.#statement, this.#count))
    }
    return rows
  }

  /** Does one request. An error ends the portal. */
  async #work(options: RequestOptions, work: () => Promise<void>): Promise<void> {
    this.#isReading = true
    try {
      await this.#run(options, work)
    } catch (error) {
      const failure = toError(error)
      this.#failure = failure
      this.#isReported = true
      this.#finish(null)
      throw failure
    } finally {
      this.#isReading = false
      if (this.#isOver) {
        this.#release()
      }
    }
  }

  /** @param command the command tag, or null for a statement whose rows were not all read. */
  #finish(command: string | null): void {
    if (this.#isOver) {
      return
    }
    this.#isOver = true
    this.#command = command
    this.#kept = []
    if (this.#cursor !== null) {
      this.#session.forget(this.#cursor.id)
    }
    // A request to stop may still be on its way, and would reach the next statement.
    if (!this.#isReading) {
      this.#release()
    }
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
