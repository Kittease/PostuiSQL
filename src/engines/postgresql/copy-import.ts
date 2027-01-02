// Writes the rows of an import with `COPY ... FROM STDIN`, which reads them as they are sent: a file
// of any length takes no more memory than a short one.
//
// scriptc makes a function that waits weigh several times as much as another: only what talks to the
// server does, or what reads a whole file.
import {
  type Column,
  type Connection,
  type ImportFailure,
  type ImportOptions,
  type ImportProgress,
  type ImportResult,
  InvalidValueError,
  nextTurn,
  type Relation,
  type Row,
  type RowImport,
  type RowReader,
  type RowSource,
  ServerError,
  sourceOf,
} from "../../core/index.ts"
import { checkImport, lostWhileSaved, importRows as sendInserts } from "../../db/import.ts"
import { type CellEncoder, cellEncoders } from "../../db/import-check.ts"
import type { CopyPieces } from "../../pg/copy-in.ts"
import { lineOfCopy } from "../../pg/copy-rows.ts"
import { runnerOf } from "../../pg/runner.ts"
import { postgresqlDialect } from "./dialect.ts"
import { copyPlaceOf, importRules, type MissingKey, missingKeyOf } from "./import-rules.ts"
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

/** Whether COPY does for a table all that INSERT would. No row when the table is gone. */
const suitsCopy =
  "SELECT relkind IN ('r', 'p') AND NOT relhasrules AND NOT pg_catalog.row_security_active(oid) FROM pg_catalog.pg_class WHERE oid = $1"

/** Rows sent in one COPY, from the index `from` to the one before `to`, and what was refused. */
interface Refusal {
  readonly from: number
  readonly to: number
  readonly error: ServerError
}

/**
 * Adds rows to a table in one transaction, as `DataService.importRows` describes.
 *
 * COPY does not do all that an INSERT does: it goes past the rules of a table, and refuses a table
 * whose policies apply to the user. Such a table receives its rows as INSERT statements, for which
 * they are all read first.
 */
export async function importRows(
  connection: Connection,
  rowImport: RowImport,
  options: ImportOptions = {},
): Promise<ImportResult> {
  const { relation, columns } = rowImport
  checkImport(connection, columns)
  const source = sourceOf(rowImport.rows)
  const copy = new CopyImport(connection, relation, columns, source, options)
  await copy.send(null)
  if (!copy.suits) {
    return sendInserts(connection, rowImport, postgresqlEngine, importRules, options)
  }
  if (copy.failure !== null) {
    return copy.failure
  }
  let refusal = copy.refusal
  if (refusal === null) {
    return { ok: true, count: copy.count }
  }

  options.onProgress?.({ phase: "locating", rows: refusal.from })
  let failure = failureOf(refusal, relation, columns)
  if (failure.firstRow < failure.lastRow) {
    refusal = await copy.findKey(refusal)
    failure = failureOf(refusal, relation, columns)
  }
  while (failure.firstRow < failure.lastRow) {
    await copy.send(refusal)
    const narrower = copy.refusal
    // In smaller groups, a row can also miss the one it refers to, further in the file.
    if (narrower === null || !isSame(narrower.error, refusal.error)) {
      break
    }
    refusal = narrower
    failure = failureOf(refusal, relation, columns)
  }
  return failure
}

/**
 * Tells what the server refused. It names the line, except for what it checks at the end: any of the
 * rows can then be at fault.
 */
function failureOf(
  { from, to, error }: Refusal,
  relation: Relation,
  columns: readonly Column[],
): ImportFailure {
  const names: string[] = []
  for (const { name } of columns) {
    names.push(name)
  }
  const place = copyPlaceOf(error, relation.name, names, to - from)
  return {
    ok: false,
    firstRow: place === null ? from + 1 : from + place.row,
    lastRow: place === null ? to : from + place.row,
    column: place?.column ?? importRules.columnsOf(error, relation, columns),
    message: importRules.sentenceOf(error),
  }
}

/** Sends the rows of one import. */
class CopyImport {
  /** Whether the rows can go through COPY. */
  suits = true
  /** How many rows the table received. */
  count = 0
  /** A value that was not sent, because its column cannot take it. */
  failure: ImportFailure | null = null
  /** What the server refused because of its rows, the last time they were sent. */
  refusal: Refusal | null = null
  readonly #connection: Connection
  readonly #relation: Relation
  readonly #columns: readonly Column[]
  readonly #source: RowSource
  readonly #encoders: readonly CellEncoder[]
  readonly #signal: AbortSignal | undefined
  readonly #onProgress: ((progress: ImportProgress) => void) | undefined

  constructor(
    connection: Connection,
    relation: Relation,
    columns: readonly Column[],
    source: RowSource,
    { signal, onProgress }: ImportOptions,
  ) {
    this.#connection = connection
    this.#relation = relation
    this.#columns = columns
    this.#source = source
    this.#encoders = cellEncoders(columns, connection.types, postgresqlEngine)
    this.#signal = signal
    this.#onProgress = onProgress
  }

  /**
   * Sends the rows and commits them, unless one is refused.
   *
   * After a refusal, sends them again up to those that were refused, which go in smaller groups, and
   * undoes them. `refusal` is then null when the row is not known: the server accepted them this time,
   * or the user cancelled. What was refused before stays true.
   */
  async send(refused: Refusal | null): Promise<void> {
    const signal = this.#signal
    const phase = refused === null ? "writing" : "locating"
    const from = refused?.from ?? 0
    const to = refused?.to ?? Number.POSITIVE_INFINITY
    const step = refused === null ? copiedRows : Math.ceil((to - from) / splitInto)
    const { oid, schema, name } = this.#relation
    const table = postgresqlDialect.relationName({ schema, name })
    const names = this.#columns.map((column) => postgresqlDialect.quoteIdentifier(column.name))
    const sql = `COPY ${table} (${names.join(", ")}) FROM STDIN`
    const feed = new Feed(this.#source)
    let sent = false
    this.refusal = null
    try {
      await this.#connection.transaction(
        async (transaction) => {
          const runner = runnerOf(transaction)
          const { rows } = await runner.execute(suitsCopy, [String(oid)], { signal })
          this.suits = rows[0]?.[0] !== "f"
          while (this.suits && feed.taken < to && feed.hasMore()) {
            const first = feed.taken
            const end = first < from ? Math.min(first + copiedRows, from) : first + step
            const pieces = this.#piecesOf(feed, Math.min(end, to), phase)
            try {
              this.count += await runner.copyPieces(sql, pieces, { signal })
            } catch (error) {
              this.#refuse(error, first, feed.taken)
              throw error
            }
          }
          if (refused !== null) {
            throw new Error("The rows were only sent to find the one at fault.")
          }
          sent = true
        },
        { signal },
      )
    } catch (error) {
      if (refused === null && this.failure === null && this.refusal === null) {
        throw sent ? lostWhileSaved(error, table) : error
      }
    } finally {
      feed.close()
    }
  }

  /**
   * Looks in the rows for the key that another table does not have, and returns the refusal of the
   * first one with it. Returns the same refusal when it is not about that, or when the server writes
   * the key in another way than the file.
   */
  async findKey(refusal: Refusal): Promise<Refusal> {
    const { from, to, error } = refusal
    const key = missingKeyOf(error)
    if (key === null) {
      return refusal
    }
    const feed = new Feed(this.#source)
    let pause = copiedRows
    try {
      while (feed.taken < to && feed.hasMore()) {
        const first = feed.taken
        const rows = feed.take(first < from ? from - first : to - first)
        const index = first < from ? -1 : this.#indexOf(key, rows)
        if (index >= 0) {
          return { from: first + index, to: first + index + 1, error }
        }
        if (feed.taken >= pause) {
          pause = feed.taken + copiedRows
          await nextTurn()
        }
      }
    } catch {
      // What was refused is known: that the file cannot be read again must not hide it.
    } finally {
      feed.close()
    }
    return refusal
  }

  /** The index of the first of some rows that has a key, or -1. */
  #indexOf(key: MissingKey, rows: readonly Row[]): number {
    for (const [index, row] of rows.entries()) {
      const values: string[] = []
      for (const name of key.columns) {
        const at = this.#columns.findIndex((column) => column.name === name)
        const value = this.#encoders[at]?.(row[at] ?? null) ?? null
        if (value !== null) {
          values.push(value)
        }
      }
      if (values.length === key.columns.length && key.isOf(values.join(", "))) {
        return index
      }
    }
    return -1
  }

  /** Keeps what ended the COPY of the rows from `from` to the one before `to`, when it is about them. */
  #refuse(error: unknown, from: number, to: number): void {
    if (error instanceof ServerError && importRules.isAboutRows(error)) {
      this.refusal = { from, to, error }
    }
  }

  /** The data of one COPY: the next rows, before the one at the index `end`. */
  #piecesOf(feed: Feed, end: number, phase: ImportProgress["phase"]): CopyPieces {
    return {
      next: () => Promise.resolve(this.#nextPiece(feed, end, phase)),
      close: () => {},
    }
  }

  /** The lines of the next rows, before the one at the index `end`, or null after the last one. */
  #nextPiece(feed: Feed, end: number, phase: ImportProgress["phase"]): Buffer | null {
    let text = ""
    while (text.length < pieceCharacters && feed.taken < end && feed.hasMore()) {
      const first = feed.taken
      const untilReport = reportedRows - (first % reportedRows)
      const rows = feed.take(Math.min(untilReport, end - first))
      for (const [index, row] of rows.entries()) {
        text += this.#lineOf(row, first + index)
      }
      if (rows.length === untilReport || feed.taken === end || !feed.hasMore()) {
        this.#onProgress?.({ phase, rows: feed.taken })
      }
    }
    return text === "" ? null : Buffer.from(text, "utf8")
  }

  /** The line of a row in the data. Throws when one of its values cannot be imported. */
  #lineOf(row: Row, index: number): string {
    let position = 0
    try {
      const values: Row = this.#encoders.map((encode, at) => {
        position = at
        return encode(row[at] ?? null)
      })
      return lineOfCopy(values)
    } catch (error) {
      if (error instanceof InvalidValueError) {
        const column = this.#columns[position]?.name ?? null
        const { message } = error
        this.failure = { ok: false, firstRow: index + 1, lastRow: index + 1, column, message }
      }
      throw error
    }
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
  hasMore(): boolean {
    while (this.#used >= this.#page.length && !this.#ended) {
      this.#reader ??= this.#source.open()
      const page = this.#reader.next()
      this.#page = page ?? []
      this.#used = 0
      this.#ended = page === null
    }
    return this.#used < this.#page.length
  }

  /** The next rows, `limit` at most. Call it when `hasMore`. */
  take(limit: number): readonly Row[] {
    const rows = this.#page.slice(this.#used, this.#used + limit)
    this.#used += rows.length
    this.taken += rows.length
    return rows
  }

  /** A COPY that was refused can still ask for rows: there are none any more. */
  close(): void {
    this.#ended = true
    this.#page = []
    this.#used = 0
    this.#reader?.close()
  }
}
