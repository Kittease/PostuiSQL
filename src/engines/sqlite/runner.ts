// Runs the statements of a connection or of a transaction, one call at a time.
import type { Portal, PortalOptions, PortalPage, RequestOptions } from "../../core/connection.ts"
import { RefusedError, ServerError } from "../../core/errors.ts"
import type { Field, ResultSet, Row, Value } from "../../core/result.ts"
import { Turns } from "../../core/turns.ts"
import { tagOf } from "./command.ts"
import type { Outcome, RowPage, Window } from "./database-file.ts"
import type { Numbers } from "./numbers.ts"
import type { Session } from "./session.ts"

/** The right to use a session, until `end`. */
export interface Turn {
  readonly session: Session
  readonly end: () => void
}

/** What a runner lets through. */
export interface RunnerRules {
  /** Whether it runs inside `Connection.transaction`, whose end belongs to us. */
  readonly inside: boolean
  /** Whether its statements may only read, on a connection that can write. */
  readonly reading: boolean
}

/** A result as the rest of the program knows it. */
export function resultOf(
  numbers: Numbers,
  { columns, command, rowCount }: Outcome,
  rows: readonly Row[],
): ResultSet {
  return {
    fields: columns.map((column) => numbers.field(column)),
    rows,
    command: tagOf(command, rowCount),
    rowCount,
    notices: [],
  }
}

const emptyResult: ResultSet = { fields: [], rows: [], command: "", rowCount: null, notices: [] }

/** Runs statements as `Connection` and `Transaction` describe. */
export class Runner {
  readonly #numbers: Numbers
  readonly #take: (signal: AbortSignal | undefined) => Promise<Turn>
  readonly #rules: RunnerRules
  #portal: SessionPortal | null = null
  #finished = false
  #failure: ServerError | null = null

  /** @param take waits for the calls made before. */
  constructor(
    numbers: Numbers,
    take: (signal: AbortSignal | undefined) => Promise<Turn>,
    rules: RunnerRules,
  ) {
    this.#numbers = numbers
    this.#take = take
    this.#rules = rules
  }

  /** The first error of SQLite. */
  get failure(): ServerError | null {
    return this.#failure
  }

  /** As `Connection.query` describes. */
  async query(sql: string, options: RequestOptions = {}): Promise<readonly ResultSet[]> {
    const { inside, reading } = this.#rules
    return this.#during(options, async (session) => {
      const results: ResultSet[] = []
      let from = 0
      while (from < sql.length) {
        const ran = await session.run(sql, [], {
          from,
          only: false,
          inside,
          reading,
          window: null,
          stored: false,
        })
        if (ran.outcome !== null) {
          const rows = await session.allRows(ran.page)
          results.push(resultOf(this.#numbers, ran.outcome, rows))
        }
        from = ran.end
      }
      return results.length === 0 ? [emptyResult] : results
    })
  }

  /**
   * As `Connection.execute` describes.
   *
   * @param window the rows to give, when the statement is a query. Null for all of them.
   */
  async execute(
    sql: string,
    params: readonly Value[],
    options: RequestOptions = {},
    window: Window | null = null,
  ): Promise<ResultSet> {
    const { inside, reading } = this.#rules
    return this.#during(options, async (session) => {
      const { outcome, page } = await session.run(sql, params, {
        from: 0,
        only: true,
        inside,
        reading,
        window,
        stored: false,
      })
      return outcome === null
        ? emptyResult
        : resultOf(this.#numbers, outcome, await session.allRows(page))
    })
  }

  /**
   * As `Connection.openPortal` describes. The statement runs to its end before the first page, and
   * the rows of a query then wait in a temporary table.
   */
  async openPortal(
    sql: string,
    params: readonly Value[],
    { signal, timeoutMs, maxRows }: PortalOptions = {},
  ): Promise<Portal> {
    const { inside, reading } = this.#rules
    const window = maxRows === undefined ? null : { offset: 0, limit: maxRows }
    const turn = await this.#take(signal)
    try {
      const { outcome, page } = await turn.session.within({ signal, timeoutMs }, () =>
        turn.session.run(sql, params, {
          from: 0,
          only: true,
          inside,
          reading,
          window,
          stored: true,
        }),
      )
      const result = outcome === null ? emptyResult : resultOf(this.#numbers, outcome, [])
      const portal = new SessionPortal(turn, result.fields, result.command, page, () => {
        this.#portal = null
      })
      if (!portal.isDone) {
        this.#portal = portal
      }
      if (this.#finished) {
        // It was asked for before the end, which now waits for it.
        await portal.close()
      }
      return portal
    } catch (error) {
      turn.end()
      throw this.#record(error)
    }
  }

  /** Closes the portal that is open, and those that open later. */
  async finish(): Promise<void> {
    this.#finished = true
    await this.#portal?.close()
  }

  /** Does `work` once the calls made before are over, within the limits of `options`. */
  async #during<T>(options: RequestOptions, work: (session: Session) => Promise<T>): Promise<T> {
    const { session, end } = await this.#take(options.signal)
    try {
      return await session.within(options, () => work(session))
    } catch (error) {
      throw this.#record(error)
    } finally {
      end()
    }
  }

  #record(error: unknown): unknown {
    if (error instanceof ServerError) {
      this.#failure ??= error
    }
    return error
  }
}

/** The rows of a statement that ran, which wait in the process that owns the file. */
class SessionPortal implements Portal {
  readonly fields: readonly Field[]
  readonly #turn: Turn
  readonly #tag: string
  readonly #turns = new Turns()
  readonly #released: () => void
  /** The rows that arrived and that nobody asked for yet. */
  #rows: readonly Row[]
  #more: boolean
  #isDone = false
  #wasRead = false

  constructor(
    turn: Turn,
    fields: readonly Field[],
    tag: string,
    { rows, more }: RowPage,
    released: () => void,
  ) {
    this.#turn = turn
    this.fields = fields
    this.#tag = tag
    this.#rows = rows
    this.#more = more
    this.#released = released
    if (fields.length === 0) {
      this.#finish(true)
    }
  }

  get isDone(): boolean {
    return this.#isDone
  }

  get command(): string | null {
    return this.#wasRead ? this.#tag : null
  }

  async fetch(limit: number, options: RequestOptions = {}): Promise<PortalPage> {
    const endTurn = await this.#turns.take(options.signal)
    try {
      if (this.#isDone) {
        return { rows: [], done: true }
      }
      if (limit < 1) {
        throw new RefusedError("A page needs at least one row.")
      }
      const { session } = this.#turn
      const rows: Row[] = []
      await session.within(options, async () => {
        while (rows.length < limit && (this.#rows.length > 0 || this.#more)) {
          if (this.#rows.length === 0) {
            const page = await session.nextPage()
            this.#rows = page.rows
            this.#more = page.more
          }
          const left = limit - rows.length
          rows.push(...this.#rows.slice(0, left))
          this.#rows = this.#rows.slice(left)
        }
      })
      const done = this.#rows.length === 0 && !this.#more
      if (done) {
        this.#finish(true)
      }
      return { rows, done }
    } catch (error) {
      if (!(error instanceof RefusedError)) {
        this.#finish(false)
      }
      throw error
    } finally {
      endTurn()
    }
  }

  async close(): Promise<void> {
    // A page takes a moment, as its rows are ready: to stop it would end the session.
    const endTurn = await this.#turns.take()
    try {
      if (!this.#isDone) {
        if (this.#more && !this.#turn.session.ended) {
          await this.#turn.session.dropRows()
        }
        this.#finish(false)
      }
    } finally {
      endTurn()
    }
  }

  #finish(wasRead: boolean): void {
    this.#isDone = true
    this.#wasRead = wasRead
    this.#rows = []
    this.#released()
    this.#turn.end()
  }
}
