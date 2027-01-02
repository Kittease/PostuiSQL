// Writes the rows of an import with `COPY ... FROM STDIN`, which reads them as they are sent: a file
// of any length takes no more memory than a short one.
import {
  type Column,
  type Connection,
  type ImportFailure,
  type ImportOptions,
  type ImportProgress,
  type ImportResult,
  InvalidValueError,
  RefusedError,
  type Relation,
  type Row,
  type RowReader,
  type RowSource,
  rowsOfSource,
  ServerError,
  type SourceImport,
  type Transaction,
} from "../../core/index.ts"
import { checkImport, importRows, lostWhileSaved } from "../../db/import.ts"
import { type CellEncoder, cellEncoders } from "../../db/import-check.ts"
import { lineOfCopy } from "../../pg/copy-rows.ts"
import { postgresqlDialect } from "./dialect.ts"
import { type CopyPlace, copyPlaceOf, importRules, missingKeyOf } from "./import-rules.ts"
import { postgresqlEngine } from "./postgresql.engine.ts"

/**
 * The rows of one COPY. The server checks the foreign keys at the end of each, and its limit of time
 * is for one statement, so a whole file is not one.
 */
const copiedRows = 10_000

/** Into how many COPY a refused one is split to find its row. */
const splitInto = 100

/** How many rows are sent between two reports of the progress. */
const reportedRows = 500

/** How much text is sent at a time. Smaller pieces are slower. */
const pieceCharacters = 64 * 1024

/** Rows sent in one COPY, from the index `from` to the one before `to`, and what was refused. */
interface Refusal {
  readonly from: number
  readonly to: number
  readonly error: ServerError
}

/** Undoes the transaction it is thrown in. */
class Undo extends Error {}

/** A value that is not sent, because its column cannot take it. */
class WrongValue extends Error {
  readonly failure: ImportFailure

  constructor(failure: ImportFailure) {
    super(failure.message)
    this.failure = failure
  }
}

/**
 * Adds rows to a table in one transaction, as `DataService.importSource` describes.
 *
 * COPY does not do all that an INSERT does: it goes past the rules of a table, and refuses a table
 * whose policies apply to the user. Such a table receives its rows as INSERT statements, for which
 * they are all read first.
 */
export async function importSource(
  connection: Connection,
  { relation, columns, source }: SourceImport,
  options: ImportOptions = {},
): Promise<ImportResult> {
  checkImport(connection, columns)
  const importer = new CopyImport(connection, relation, columns, source, options)
  const result = await importer.run()
  if (result !== null) {
    return result
  }
  const rows = await rowsOfSource(source)
  return importRows(connection, { relation, columns, rows }, postgresqlEngine, importRules, options)
}

/** Whether COPY does for a table all that INSERT would. */
async function takesCopy(
  transaction: Transaction,
  { oid }: Relation,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (transaction.copyIn === undefined) {
    return false
  }
  const { rows } = await transaction.execute(
    "SELECT relkind IN ('r', 'p') AND NOT relhasrules AND NOT pg_catalog.row_security_active(oid) FROM pg_catalog.pg_class WHERE oid = $1",
    [String(oid)],
    { signal },
  )
  // Without an answer the table is gone, which the COPY says.
  return rows[0]?.[0] !== "f"
}

/** Sends the rows of one import. */
class CopyImport {
  readonly #connection: Connection
  readonly #relation: Relation
  readonly #columns: readonly Column[]
  readonly #source: RowSource
  readonly #encoders: readonly CellEncoder[]
  readonly #signal: AbortSignal | undefined
  readonly #onProgress: (progress: ImportProgress) => void
  readonly #table: string
  readonly #sql: string
  #refusal: Refusal | null = null

  constructor(
    connection: Connection,
    relation: Relation,
    columns: readonly Column[],
    source: RowSource,
    options: ImportOptions,
  ) {
    this.#connection = connection
    this.#relation = relation
    this.#columns = columns
    this.#source = source
    this.#encoders = cellEncoders(columns, connection.types, postgresqlEngine)
    this.#signal = options.signal
    this.#onProgress = options.onProgress ?? (() => {})
    const { schema, name } = relation
    this.#table = postgresqlDialect.relationName({ schema, name })
    const names = columns.map((column) => postgresqlDialect.quoteIdentifier(column.name))
    this.#sql = `COPY ${this.#table} (${names.join(", ")}) FROM STDIN`
  }

  /** Writes the rows and commits them, unless one is refused. Null when COPY is not for this table. */
  async run(): Promise<ImportResult | null> {
    let count: number | null
    try {
      count = await this.#write()
    } catch (error) {
      if (error instanceof WrongValue) {
        return error.failure
      }
      if (this.#refusal === null) {
        throw error
      }
      return this.#explain(this.#refusal)
    }
    return count === null ? null : { ok: true, count }
  }

  /** Returns how many rows the table received, or null when COPY is not for it. */
  async #write(): Promise<number | null> {
    const feed = new Feed(this.#source)
    let count = 0
    let sent = false
    let suits = true
    try {
      await this.#connection.transaction(
        async (transaction) => {
          suits = await takesCopy(transaction, this.#relation, this.#signal)
          while (suits && (await feed.hasMore())) {
            count += await this.#copy(transaction, feed, copiedRows, "writing")
          }
          sent = true
        },
        { signal: this.#signal },
      )
    } catch (error) {
      throw sent ? lostWhileSaved(error, this.#table) : error
    } finally {
      await feed.close()
    }
    return suits ? count : null
  }

  /** Says which row was refused. The server names its line, except for what it checks at the end. */
  async #explain(first: Refusal): Promise<ImportFailure> {
    let refusal = first
    let place = this.#placeOf(refusal)
    this.#onProgress({ phase: "locating", rows: first.from })
    if (place === null) {
      const index = await this.#findKey(refusal)
      if (index !== null) {
        refusal = { from: index, to: index + 1, error: refusal.error }
      }
    }
    while (place === null && refusal.to - refusal.from > 1) {
      const narrower = await this.#narrow(refusal)
      // In smaller groups, a row can also miss the one it refers to, further in the file.
      if (narrower === null || !isSame(narrower.error, refusal.error)) {
        break
      }
      refusal = narrower
      place = this.#placeOf(refusal)
    }
    const { from, to, error } = refusal
    return {
      ok: false,
      firstRow: place === null ? from + 1 : from + place.row,
      lastRow: place === null ? to : from + place.row,
      column: place?.column ?? importRules.columnsOf(error, this.#relation, this.#columns),
      message: importRules.sentenceOf(error),
    }
  }

  #placeOf({ from, to, error }: Refusal): CopyPlace | null {
    const names = this.#columns.map(({ name }) => name)
    return copyPlaceOf(error, this.#relation.name, names, to - from)
  }

  /**
   * Looks in the rows for the key that another table does not have, and returns the index of the
   * first one with it. Null when the error is not about that, or when the server writes the key in
   * another way than the file.
   */
  async #findKey({ from, to, error }: Refusal): Promise<number | null> {
    const key = missingKeyOf(error)
    const positions = (key?.columns ?? []).map((name) =>
      this.#columns.findIndex((column) => column.name === name),
    )
    if (key === null || positions.includes(-1)) {
      return null
    }
    const feed = new Feed(this.#source)
    try {
      let index = 0
      while (index < to && (await feed.hasMore())) {
        for (const row of await feed.take(index < from ? from - index : to - index)) {
          if (index >= from) {
            const values = positions.map((at) => this.#encoders[at]?.(row[at] ?? null) ?? null)
            if (!values.includes(null) && key.isOf(values.join(", "))) {
              return index
            }
          }
          index++
        }
      }
    } catch {
      // What was refused is known: that the file cannot be read again must not hide it.
    } finally {
      await feed.close()
    }
    return null
  }

  /**
   * Sends the rows again, up to those that were refused, which go in smaller groups, and undoes them.
   * Returns what the server refused, or null when that is not known: it accepted them this time, or
   * the user cancelled. What was refused before stays true.
   */
  async #narrow({ from, to }: Refusal): Promise<Refusal | null> {
    this.#refusal = null
    const step = Math.ceil((to - from) / splitInto)
    const feed = new Feed(this.#source)
    try {
      await this.#connection.transaction(
        async (transaction) => {
          while (feed.taken < to && (await feed.hasMore())) {
            const size =
              feed.taken < from
                ? Math.min(copiedRows, from - feed.taken)
                : Math.min(step, to - feed.taken)
            await this.#copy(transaction, feed, size, "locating")
          }
          throw new Undo()
        },
        { signal: this.#signal },
      )
    } catch {
      // Always, since nothing may be written.
    } finally {
      await feed.close()
    }
    return this.#refusal
  }

  /** Sends one COPY, of that many rows or those that are left. Returns how many the table received. */
  async #copy(
    transaction: Transaction,
    feed: Feed,
    size: number,
    phase: ImportProgress["phase"],
  ): Promise<number> {
    const from = feed.taken
    try {
      // With the type of the generator, scriptc 0.6.0 gives `undefined` to a method that is optional.
      const pieces: AsyncIterable<Buffer> = this.#pieces(feed, size, phase)
      const count = await transaction.copyIn?.(this.#sql, pieces, { signal: this.#signal })
      if (count === undefined) {
        // `takesCopy` was not asked. Going on would pass for an import.
        throw new RefusedError("This server has no COPY.")
      }
      return count
    } catch (error) {
      if (error instanceof ServerError && importRules.isAboutRows(error)) {
        this.#refusal = { from, to: feed.taken, error }
      }
      throw error
    }
  }

  /** The text of that many rows, in pieces. */
  async *#pieces(
    feed: Feed,
    size: number,
    phase: ImportProgress["phase"],
  ): AsyncGenerator<Buffer, void, undefined> {
    const end = feed.taken + size
    let text = ""
    while (feed.taken < end && (await feed.hasMore())) {
      const first = feed.taken
      const untilReport = reportedRows - (first % reportedRows)
      const rows = await feed.take(Math.min(untilReport, end - first))
      for (const [index, row] of rows.entries()) {
        text += this.#lineOf(row, first + index)
      }
      if (text.length >= pieceCharacters) {
        yield Buffer.from(text, "utf8")
        text = ""
      }
      if (rows.length === untilReport || feed.taken === end || !(await feed.hasMore())) {
        this.#onProgress({ phase, rows: feed.taken })
      }
    }
    if (text !== "") {
      yield Buffer.from(text, "utf8")
    }
  }

  /** The line of a row in the data, unless one of its values cannot be imported. */
  #lineOf(row: Row, index: number): string {
    const values = this.#encoders.map((encode, position) => {
      try {
        return encode(row[position] ?? null)
      } catch (error) {
        if (error instanceof InvalidValueError) {
          const column = this.#columns[position]?.name ?? null
          const place = index + 1
          const { message } = error
          throw new WrongValue({ ok: false, firstRow: place, lastRow: place, column, message })
        }
        throw error
      }
    })
    return lineOfCopy(values)
  }
}

/** Whether two refusals are about the same thing, for an error whose detail has the key. */
function isSame(error: ServerError, before: ServerError): boolean {
  return (
    error.code === before.code && (missingKeyOf(before) === null || error.detail === before.detail)
  )
}

/** Gives the rows of a source in the number that is asked for. */
class Feed {
  /** How many rows were taken. */
  taken = 0
  readonly #source: RowSource
  #reader: RowReader | null = null
  #page: readonly Row[] = []
  /** How many rows of the page were taken. */
  #used = 0
  #ended = false

  constructor(source: RowSource) {
    this.#source = source
  }

  /** Whether a row is left. Reads the next ones when it has to. */
  async hasMore(): Promise<boolean> {
    while (this.#used >= this.#page.length && !this.#ended) {
      this.#reader ??= await this.#source.open()
      const page = await this.#reader.next()
      this.#page = page ?? []
      this.#used = 0
      this.#ended = page === null
    }
    return this.#used < this.#page.length
  }

  /** The next rows: one at least when `hasMore`, and `limit` at most. */
  async take(limit: number): Promise<readonly Row[]> {
    if (!(await this.hasMore())) {
      return []
    }
    const rows = this.#page.slice(this.#used, this.#used + limit)
    this.#used += rows.length
    this.taken += rows.length
    return rows
  }

  /** A COPY that was refused can still ask for rows: there are none any more. */
  async close(): Promise<void> {
    this.#ended = true
    this.#page = []
    this.#used = 0
    await this.#reader?.close()
  }
}
