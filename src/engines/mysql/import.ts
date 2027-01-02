// Writes the rows of an import on MySQL and MariaDB. `src/db/import.ts` cannot: it sends the text of a
// file as it is, which these servers would read as another value for bytes, bits and booleans, and it
// counts on a server that undoes everything.
import {
  allRows,
  type Codec,
  type Column,
  type Connection,
  ConnectionError,
  cancelledError,
  type Dialect,
  type ImportFailure,
  type ImportOptions,
  type ImportResult,
  InvalidValueError,
  isCancelled,
  RefusedError,
  type Relation,
  type Row,
  type RowImport,
  ServerError,
  type Transaction,
  type TypeRegistry,
  type Value,
} from "../../core/index.ts"
import { needsValue } from "../../db/import-check.ts"
import { columnIn, isAltered } from "./apply.ts"
import { MysqlError } from "./errors.ts"
import { assignedParts } from "./value-parts.ts"

/** The rows of one statement: enough for the round trips to cost little. */
const batchRows = 500

/** The protocol counts the parameters with 16 bits. */
const maxParameters = 65_535

/** How long the values of one statement can be. The servers refuse a packet of 16 MB or more. */
const batchCharacters = 1_000_000

/** How many rows are checked before the program can do something else. */
const checkedAtOnce = 2000

/** Adds rows to a table, as `DataService.importRows` does. */
export type ImportRows = (
  connection: Connection,
  rows: RowImport,
  options?: ImportOptions,
) => Promise<ImportResult>

/** Rows sent in one statement, from the index `from` to the one before `to`. */
interface Batch {
  readonly from: number
  readonly to: number
  readonly sql: string
  readonly params: readonly Value[]
}

/** What was refused, and where. */
interface Refusal {
  readonly from: number
  readonly to: number
  readonly column: string | null
  readonly message: string
}

/** Leaves the transaction, which is then rolled back. */
class Undo extends Error {}

/**
 * Creates `DataService.importRows` of an engine.
 *
 * Every value is checked before anything is sent, and written as its column takes it. The rows go in
 * one transaction, or none does. A table that cannot undo a change receives them one by one: with
 * several in a statement, its server would change a wrong value instead of refusing it, and nobody
 * could tell which ones stay.
 */
export function createImport(dialect: Dialect, types: () => TypeRegistry): ImportRows {
  return async (connection, rowImport, options = {}) => {
    const { columns, relation } = rowImport
    if (connection.target.readOnly) {
      throw new RefusedError("This profile is read-only. Nothing was imported.")
    }
    if (columns.length === 0) {
      throw new RefusedError("No column of the table would receive a value. Nothing was imported.")
    }
    const registry = types()
    const codecs = columns.map(({ typeOid }) => registry.codec(typeOid))
    const rows = allRows(rowImport.rows)
    const wrong = await checkRows(rows, columns, codecs, options.signal)
    if (wrong !== null) {
      return wrong
    }
    const writer = new Writer(connection, rowImport, rows, codecs, dialect, options)
    return (relation.withoutRollback ?? null) === null ? writer.writeAll() : writer.writeEach()
  }
}

/** Looks for the first value that its column cannot take. */
async function checkRows(
  rows: readonly Row[],
  columns: readonly Column[],
  codecs: readonly Codec[],
  signal: AbortSignal | undefined,
): Promise<ImportFailure | null> {
  for (const [index, row] of rows.entries()) {
    if (index > 0 && index % checkedAtOnce === 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0)
      })
    }
    if (signal?.aborted) {
      throw cancelledError()
    }
    for (const [position, column] of columns.entries()) {
      const message = problemOf(row[position] ?? null, column, codecs[position])
      if (message !== null) {
        return { ok: false, firstRow: index + 1, lastRow: index + 1, column: column.name, message }
      }
    }
  }
  return null
}

function problemOf(value: Value, column: Column, codec: Codec | undefined): string | null {
  if (value === null) {
    return column.nullable ? null : needsValue
  }
  let text: string
  try {
    text = codec?.encode(value) ?? value
  } catch (error) {
    if (error instanceof InvalidValueError) {
      return error.message
    }
    throw error
  }
  if (column.identity !== null && /^0+$/.test(text)) {
    return "0 asks the server for the next number, so the row would get another one. Remove the column from the file to let the server number the rows."
  }
  const limit = Number(/^(?:var)?char\((\d+)\)$/.exec(column.typeName)?.[1] ?? Number.NaN)
  // An emoji has a length of 2. The server cuts the spaces at the end.
  if (text.length > limit && [...text].length > limit && [...text.trimEnd()].length > limit) {
    return `It has ${[...text].length} characters, and ${column.typeName} takes ${limit} at most.`
  }
  return null
}

/** Sends the rows of one import. */
class Writer {
  readonly #connection: Connection
  readonly #relation: Relation
  readonly #columns: readonly Column[]
  readonly #rows: readonly Row[]
  readonly #codecs: readonly Codec[]
  readonly #options: ImportOptions
  readonly #table: string
  readonly #head: string

  constructor(
    connection: Connection,
    { relation, columns }: RowImport,
    rows: readonly Row[],
    codecs: readonly Codec[],
    dialect: Dialect,
    options: ImportOptions,
  ) {
    this.#connection = connection
    this.#relation = relation
    this.#columns = columns
    this.#rows = rows
    this.#codecs = codecs
    this.#options = options
    this.#table = dialect.relationName({ schema: relation.schema, name: relation.name })
    const names = columns.map(({ name }) => dialect.quoteIdentifier(name)).join(", ")
    this.#head = `INSERT INTO ${this.#table} (${names})\nVALUES `
  }

  /** Writes every row in one transaction, or none. */
  async writeAll(): Promise<ImportResult> {
    const { signal, onProgress } = this.#options
    let count = 0
    let sent = false
    let refusal: Refusal | null = null
    try {
      await this.#connection.transaction(
        async (transaction) => {
          for (let from = 0; from < this.#rows.length; ) {
            const batch = this.#batch(from, batchRows)
            const answer = await this.#send(transaction, batch)
            if (answer.refusal !== null) {
              refusal = answer.refusal
              throw new Undo()
            }
            count += answer.count
            from = batch.to
            onProgress?.({ phase: "writing", rows: from })
          }
          sent = true
        },
        { signal },
      )
    } catch (error) {
      if (sent && error instanceof ConnectionError) {
        throw new ConnectionError(
          error.problem,
          `The connection was lost while the import was being saved, so its rows may be in ${this.#table} or not. Look at the table before you import the file again.`,
        )
      }
      if (refusal === null) {
        throw error
      }
    }
    return refusal === null
      ? { ok: true, count }
      : failureOf((await this.#locate(refusal)) ?? refusal)
  }

  /**
   * Finds the row at fault among those of a statement: the rows are sent again up to there, then one
   * by one, and undone. Returns null when it is not known: the server accepted them this time, or the
   * user cancelled. What was refused before stays true.
   */
  async #locate({ from, to }: Refusal): Promise<Refusal | null> {
    if (to - from === 1) {
      return null
    }
    const { signal, onProgress } = this.#options
    let found: Refusal | null = null
    try {
      await this.#connection.transaction(
        async (transaction) => {
          for (let at = 0; at < to; ) {
            const batch = at < from ? this.#batch(at, from - at) : this.#batch(at, 1)
            found = (await this.#send(transaction, batch)).refusal
            if (found !== null) {
              break
            }
            at = batch.to
            onProgress?.({ phase: "locating", rows: at })
          }
          throw new Undo()
        },
        { signal },
      )
    } catch {
      // Always, since nothing may be written.
    }
    return found
  }

  /** Writes the rows one by one in a table that keeps them whatever comes next. */
  async writeEach(): Promise<ImportResult> {
    const connection = this.#connection
    if (connection.transactionState !== "idle") {
      // As for the other tables. This one would not be undone with the rest.
      throw new RefusedError(
        "A transaction is already open in this session. Commit it or roll it back, then try again.",
      )
    }
    let count = 0
    for (const index of this.#rows.keys()) {
      const row = index + 1
      const stopped = (message: string, written: number): ImportFailure => ({
        ok: false,
        firstRow: row,
        lastRow: row,
        column: null,
        message,
        written,
      })
      try {
        const answer = await this.#send(connection, this.#batch(index, 1))
        const { refusal } = answer
        if (refusal !== null) {
          // A value that the server changed is written by now.
          const written = answer.count === 0 ? index : row
          return failureOf(refusal, written)
        }
        count += answer.count
      } catch (error) {
        if (index === 0) {
          throw error
        }
        if (isCancelled(error)) {
          return stopped("The import was cancelled.", index)
        }
        if (error instanceof ConnectionError) {
          return stopped(
            `${withEnd(error.message)} Nobody knows if this row was written: look at the table before you import the rest.`,
            index,
          )
        }
        if (error instanceof ServerError) {
          return stopped(withEnd(error.message), index)
        }
        throw error
      }
      this.#options.onProgress?.({ phase: "writing", rows: row })
    }
    return { ok: true, count }
  }

  /** The statement for the rows from an index on: as many as `most`, and as it can hold. */
  #batch(from: number, most: number): Batch {
    const width = this.#columns.length
    const last = Math.min(
      this.#rows.length,
      from + Math.max(1, Math.min(most, batchRows, Math.floor(maxParameters / width))),
    )
    const params: Value[] = []
    const groups: string[] = []
    let characters = 0
    let to = from
    while (to < last && (to === from || characters < batchCharacters)) {
      const row = this.#rows[to] ?? []
      const values: string[] = []
      for (const [position, { name, typeOid }] of this.#columns.entries()) {
        const value = row[position] ?? null
        const encoded = value === null ? null : (this.#codecs[position]?.encode(value) ?? value)
        let sql = ""
        for (const part of assignedParts(name, encoded, typeOid)) {
          if (typeof part === "string") {
            sql += part
          } else {
            sql += "?"
            params.push(part.value)
            characters += part.value?.length ?? 0
          }
        }
        values.push(sql)
      }
      groups.push(`(${values.join(", ")})`)
      to++
    }
    return { from, to, sql: this.#head + groups.join(", "), params }
  }

  /** Sends one statement. Returns how many rows the table received, and what the server refused. */
  async #send(
    session: Pick<Transaction, "execute">,
    { from, to, sql, params }: Batch,
  ): Promise<{ readonly count: number; readonly refusal: Refusal | null }> {
    const { signal } = this.#options
    try {
      const { rowCount, notices } = await session.execute(sql, params, { signal })
      const count = rowCount ?? to - from
      const altered = notices.find(isAltered)
      if (altered === undefined) {
        return { count, refusal: null }
      }
      const said = withEnd(withoutRow(altered.message))
      const message = `The server would write another value than the one it was given: ${said}`
      return { count, refusal: { from, to, column: this.#columnOf(altered.message), message } }
    } catch (error) {
      if (!(error instanceof MysqlError) || !isAboutRows(error)) {
        throw error
      }
      const message = withEnd(withoutRow(error.message))
      return { count: 0, refusal: { from, to, column: this.#columnOf(error.message), message } }
    }
  }

  /** The columns that a message is about, separated by commas, when it tells. */
  #columnOf(message: string): string | null {
    const names = this.#columns.map(({ name }) => name)
    const named = columnIn(message, names)
    if (named !== null) {
      return named
    }
    const foreign = /\bFOREIGN KEY \(([^()]+)\) REFERENCES\b/.exec(message)?.[1]
    if (foreign !== undefined) {
      const columns = foreign.split(", ").map((name) => name.replace(/^`(.*)`$/, "$1"))
      return columns.every((name) => names.includes(name)) ? columns.join(", ") : null
    }
    // `Duplicate entry '1-2' for key 'order_lines.PRIMARY'`, where the value can hold anything.
    const start = message.lastIndexOf(" for key '")
    const key = start === -1 ? null : message.slice(start + 10).replace(/'$/, "")
    const { primaryKey, uniqueKeys, name } = this.#relation
    const keys = [...(primaryKey === null ? [] : [primaryKey]), ...uniqueKeys]
    const found = keys.find((one) => key === one.name || key === `${name}.${one.name}`)
    return found?.columns.join(", ") ?? null
  }
}

/**
 * Whether other rows could have been accepted: a wrong value, a constraint, a view or a trigger that
 * refuses. A right that is missing, for example, is not about the rows.
 */
function isAboutRows({ problem, sqlState }: MysqlError): boolean {
  return problem === "constraint" || problem === "value" || /^4[45]/.test(sqlState)
}

/** @param written how many rows stay in the table all the same. */
function failureOf({ from, to, column, message }: Refusal, written = 0): ImportFailure {
  return written === 0
    ? { ok: false, firstRow: from + 1, lastRow: to, column, message }
    : { ok: false, firstRow: from + 1, lastRow: to, column, message, written }
}

/** The server counts the rows of its statement, or of that of a trigger: not those of the file. */
function withoutRow(message: string): string {
  return message.replace(/ at row \d+\.?$/, "")
}

function withEnd(message: string): string {
  return /[.!?]$/.test(message) ? message : `${message}.`
}
