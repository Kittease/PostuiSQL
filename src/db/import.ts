// Writes the rows of an import in one transaction, and finds the row at fault when one is refused.
import type { Column, Relation } from "../core/catalog.ts"
import type { Connection, Transaction } from "../core/connection.ts"
import type { Dialect } from "../core/dialect.ts"
import type { Engine } from "../core/engine.ts"
import { ConnectionError, RefusedError, ServerError } from "../core/errors.ts"
import {
  allRows,
  type ImportFailure,
  type ImportOptions,
  type ImportProgress,
  type ImportResult,
  type RowImport,
} from "../core/import.ts"
import type { Row, Value } from "../core/result.ts"
import { type CellCheck, cellChecks } from "./import-check.ts"

/** The rows of one statement: enough for the round trips to cost little. */
const batchRows = 500

/** Into how many statements a refused one is split to find its row. */
const splitInto = 25

/** Rows sent in one statement, from the index `from` to the one before `to`. */
interface Batch {
  readonly from: number
  readonly to: number
}

/** What was refused, and where. */
interface Refusal {
  readonly batch: Batch
  readonly error: ServerError
}

/** What an import has to know about a server, and how to read its errors. */
export interface ImportRules {
  /** How many parameters a statement can have. */
  readonly maxParameters: number
  /**
   * Whether other rows could have been accepted: a wrong value, a constraint, a view or a trigger
   * that refuses. A right that is missing, for example, is not about the rows.
   */
  readonly isAboutRows: (error: ServerError) => boolean
  /** The number, from 1, of the parameter whose text the server could not read, or null. */
  readonly parameterOf: (error: ServerError) => number | null
  /**
   * The names of the columns the error is about, when it tells, separated by commas.
   *
   * @param columns those of the relation that receive values.
   */
  readonly columnsOf: (
    error: ServerError,
    relation: Relation,
    columns: readonly Column[],
  ) => string | null
  /** What the server said, as sentences for the user. */
  readonly sentenceOf: (error: ServerError) => string
}

/** Undoes the transaction it is thrown in. */
class Undo extends Error {}

/**
 * Adds rows to a table in one transaction, as `DataService.importRows` describes.
 *
 * Each batch is checked here before it is sent, which names the row and the column at once. The
 * server only says that a statement failed: the rows are then written again, in statements that get
 * smaller around the one at fault, and undone each time.
 *
 * @param engine that of the connection.
 * @param rules those of its server.
 */
export async function importRows(
  connection: Connection,
  rowImport: RowImport,
  engine: Engine,
  rules: ImportRules,
  options: ImportOptions = {},
): Promise<ImportResult> {
  const { relation, columns } = rowImport
  checkImport(connection, columns)
  const rows = allRows(rowImport.rows)
  const writer = new Writer(connection, rowImport, rows, engine, rules, options)
  const size = Math.max(1, Math.min(batchRows, Math.floor(rules.maxParameters / columns.length)))
  const first = await writer.write(batches(0, rows.length, size))
  if (first.failure !== null) {
    return first.failure
  }
  if (first.refusal === null) {
    return { ok: true, count: first.count }
  }

  let { batch, error } = first.refusal
  while (
    batch.to - batch.from > 1 &&
    parameterAtFault(error, batch, columns.length, rules) === null
  ) {
    const step = Math.ceil((batch.to - batch.from) / splitInto)
    const before = batches(0, batch.from, size)
    const refusal = await writer.locate([...before, ...batches(batch.from, batch.to, step)])
    if (refusal === null) {
      break
    }
    batch = refusal.batch
    error = refusal.error
  }
  return failureOf({ batch, error }, relation, columns, rules)
}

/** Throws a `RefusedError` for an import that cannot start, before anything is sent. */
export function checkImport(connection: Connection, columns: readonly Column[]): void {
  if (connection.target.readOnly) {
    throw new RefusedError("This profile is read-only. Nothing was imported.")
  }
  if (columns.length === 0) {
    throw new RefusedError("No column of the table would receive a value. Nothing was imported.")
  }
}

/** The error to report when an import failed while it was being committed. */
export function lostWhileSaved(error: unknown, table: string): unknown {
  return error instanceof ConnectionError
    ? new ConnectionError(
        error.problem,
        `The connection was lost while the import was being saved, so its rows may be in ${table} or not. Look at the table before you import the file again.`,
      )
    : error
}

/** Cuts the rows between two indexes in groups of that size. */
function batches(from: number, to: number, size: number): Batch[] {
  const cut: Batch[] = []
  for (let start = from; start < to; start += size) {
    cut.push({ from: start, to: Math.min(start + size, to) })
  }
  return cut
}

/** How the first attempt ended. At most one of `failure` and `refusal` is there. */
interface Outcome {
  readonly count: number
  /** A value that was not sent, because its column cannot take it. */
  readonly failure: ImportFailure | null
  /** A statement that the server refused because of its rows. */
  readonly refusal: Refusal | null
}

/** Sends the rows of one import. */
class Writer {
  readonly #connection: Connection
  readonly #columns: readonly Column[]
  readonly #rows: readonly Row[]
  readonly #checks: readonly CellCheck[]
  readonly #dialect: Dialect
  readonly #rules: ImportRules
  readonly #signal: AbortSignal | undefined
  readonly #onProgress: (progress: ImportProgress) => void
  readonly #table: string
  readonly #head: string
  #refusal: Refusal | null = null
  #failure: ImportFailure | null = null

  constructor(
    connection: Connection,
    { relation, columns }: RowImport,
    rows: readonly Row[],
    engine: Engine,
    rules: ImportRules,
    options: ImportOptions,
  ) {
    const { dialect } = engine
    this.#connection = connection
    this.#columns = columns
    this.#rows = rows
    this.#checks = cellChecks(columns, connection.types, engine)
    this.#dialect = dialect
    this.#rules = rules
    this.#signal = options.signal
    this.#onProgress = options.onProgress ?? (() => {})
    this.#table = dialect.relationName({ schema: relation.schema, name: relation.name })
    const names = columns.map(({ name }) => dialect.quoteIdentifier(name)).join(", ")
    // Without it, the server refuses to take the numbers of the file for such a column.
    const isOverriding =
      dialect.identityOverride !== "" && columns.some(({ identity }) => identity === "always")
    const override = isOverriding ? ` ${dialect.identityOverride}` : ""
    this.#head = `INSERT INTO ${this.#table} (${names})${override}\nVALUES `
  }

  /** Writes the rows and commits them, unless one is refused. */
  async write(groups: readonly Batch[]): Promise<Outcome> {
    let count = 0
    let sent = false
    try {
      await this.#connection.transaction(
        async (transaction) => {
          for (const batch of groups) {
            this.#check(batch)
            count += await this.#send(transaction, batch)
            this.#onProgress({ phase: "writing", rows: batch.to })
          }
          sent = true
        },
        { signal: this.#signal },
      )
    } catch (error) {
      if (this.#failure === null && this.#refusal === null) {
        throw sent ? lostWhileSaved(error, this.#table) : error
      }
    }
    return { count, failure: this.#failure, refusal: this.#refusal }
  }

  /**
   * Sends the rows again and undoes them. Returns what the server refused, or null when that is not
   * known: it accepted them this time, or the user cancelled. What was refused before stays true.
   */
  async locate(groups: readonly Batch[]): Promise<Refusal | null> {
    this.#refusal = null
    try {
      await this.#connection.transaction(
        async (transaction) => {
          for (const batch of groups) {
            await this.#send(transaction, batch)
            this.#onProgress({ phase: "locating", rows: batch.to })
          }
          throw new Undo()
        },
        { signal: this.#signal },
      )
    } catch {
      // Always, since nothing may be written.
    }
    return this.#refusal
  }

  /** Stops at the first value of a batch that its column cannot take. */
  #check(batch: Batch): void {
    for (let index = batch.from; index < batch.to; index++) {
      const row = this.#rows[index] ?? []
      for (const [position, check] of this.#checks.entries()) {
        const message = check(row[position] ?? null)
        if (message !== null) {
          const column = this.#columns[position]?.name ?? null
          this.#failure = { ok: false, firstRow: index + 1, lastRow: index + 1, column, message }
          throw new Undo()
        }
      }
    }
  }

  /** Sends one statement. Returns how many rows the table received. */
  async #send(transaction: Transaction, batch: Batch): Promise<number> {
    const width = this.#columns.length
    const params: Value[] = []
    const groups: string[] = []
    for (const row of this.#rows.slice(batch.from, batch.to)) {
      const names: string[] = []
      for (let position = 0; position < width; position++) {
        params.push(row[position] ?? null)
        names.push(this.#dialect.placeholder(params.length))
      }
      groups.push(`(${names.join(", ")})`)
    }
    try {
      const sql = this.#head + groups.join(", ")
      const { rowCount } = await transaction.execute(sql, params, { signal: this.#signal })
      return rowCount ?? groups.length
    } catch (error) {
      if (error instanceof ServerError && this.#rules.isAboutRows(error)) {
        this.#refusal = { batch, error }
      }
      throw error
    }
  }
}

/** The index of the parameter that the error is about, among those of the batch, or null. */
function parameterAtFault(
  error: ServerError,
  batch: Batch,
  width: number,
  rules: ImportRules,
): number | null {
  const index = (rules.parameterOf(error) ?? 0) - 1
  return index >= 0 && index < (batch.to - batch.from) * width ? index : null
}

function failureOf(
  { batch, error }: Refusal,
  relation: Relation,
  columns: readonly Column[],
  rules: ImportRules,
): ImportFailure {
  const parameter = parameterAtFault(error, batch, columns.length, rules)
  const found = parameter === null ? null : batch.from + Math.floor(parameter / columns.length)
  const named = parameter === null ? undefined : columns[parameter % columns.length]
  return {
    ok: false,
    firstRow: (found ?? batch.from) + 1,
    lastRow: (found ?? batch.to - 1) + 1,
    column: named?.name ?? rules.columnsOf(error, relation, columns),
    message: rules.sentenceOf(error),
  }
}
