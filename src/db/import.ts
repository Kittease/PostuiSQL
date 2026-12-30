// Writes the rows of an import in one transaction, and finds the row at fault when one is refused.
import type { Column, Relation } from "../core/catalog.ts"
import type { Connection, Transaction } from "../core/connection.ts"
import { ConnectionError, PgError, RefusedError } from "../core/errors.ts"
import type {
  ImportFailure,
  ImportOptions,
  ImportProgress,
  ImportResult,
  RowImport,
} from "../core/import.ts"
import { quoteIdentifier } from "../core/quote.ts"
import type { Row, Value } from "../core/result.ts"
import { type CellCheck, cellChecks } from "./import-check.ts"

/** The rows of one statement: enough for the round trips to cost little. */
const batchRows = 500

/** The protocol counts the parameters of a statement with 16 bits. */
const maxParameters = 65_535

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
  readonly error: PgError
}

/** Undoes the transaction it is thrown in. */
class Undo extends Error {}

/**
 * Adds rows to a table in one transaction, as `DataService.importRows` describes.
 *
 * Each batch is checked here before it is sent, which names the row and the column at once. The
 * server only says that a statement failed: the rows are then written again, in statements that get
 * smaller around the one at fault, and undone each time.
 */
export async function importRows(
  connection: Connection,
  rowImport: RowImport,
  options: ImportOptions = {},
): Promise<ImportResult> {
  const { relation, columns, rows } = rowImport
  if (connection.target.readOnly) {
    throw new RefusedError("This profile is read-only. Nothing was imported.")
  }
  if (columns.length === 0) {
    throw new RefusedError("No column of the table would receive a value. Nothing was imported.")
  }
  const writer = new Writer(connection, rowImport, options)
  const size = Math.max(1, Math.min(batchRows, Math.floor(maxParameters / columns.length)))
  const first = await writer.write(batches(0, rows.length, size))
  if (first.failure !== null) {
    return first.failure
  }
  if (first.refusal === null) {
    return { ok: true, count: first.count }
  }

  let { batch, error } = first.refusal
  while (batch.to - batch.from > 1 && parameterAtFault(error, batch, columns.length) === null) {
    const step = Math.ceil((batch.to - batch.from) / splitInto)
    const before = batches(0, batch.from, size)
    const refusal = await writer.locate([...before, ...batches(batch.from, batch.to, step)])
    if (refusal === null) {
      break
    }
    batch = refusal.batch
    error = refusal.error
  }
  return failureOf({ batch, error }, relation, columns)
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
  readonly #signal: AbortSignal | undefined
  readonly #onProgress: (progress: ImportProgress) => void
  readonly #table: string
  readonly #head: string
  #refusal: Refusal | null = null
  #failure: ImportFailure | null = null

  constructor(connection: Connection, rowImport: RowImport, options: ImportOptions) {
    const { relation, columns, rows } = rowImport
    this.#connection = connection
    this.#columns = columns
    this.#rows = rows
    this.#checks = cellChecks(columns, connection.types)
    this.#signal = options.signal
    this.#onProgress = options.onProgress ?? (() => {})
    this.#table = `${quoteIdentifier(relation.schema)}.${quoteIdentifier(relation.name)}`
    const names = columns.map(({ name }) => quoteIdentifier(name)).join(", ")
    // Without it, the server refuses to take the numbers of the file for such a column.
    const overriding = columns.some(({ identity }) => identity === "always")
    this.#head = `INSERT INTO ${this.#table} (${names})${overriding ? " OVERRIDING SYSTEM VALUE" : ""}\nVALUES `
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
      if (sent && error instanceof ConnectionError) {
        throw new ConnectionError(
          error.problem,
          `The connection was lost while the import was being saved, so its rows may be in ${this.#table} or not. Look at the table before you import the file again.`,
        )
      }
      if (this.#failure === null && this.#refusal === null) {
        throw error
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
        names.push(`$${params.length}`)
      }
      groups.push(`(${names.join(", ")})`)
    }
    try {
      const sql = this.#head + groups.join(", ")
      const { rowCount } = await transaction.execute(sql, params, { signal: this.#signal })
      return rowCount ?? groups.length
    } catch (error) {
      if (error instanceof PgError && isAboutRows(error)) {
        this.#refusal = { batch, error }
      }
      throw error
    }
  }
}

/**
 * Whether another row could have been accepted: a wrong value, a constraint, a view or a trigger
 * that refuses. A right that is missing, for example, is not about the rows.
 */
function isAboutRows({ code }: PgError): boolean {
  return ["22", "23", "44", "P0"].includes(code.slice(0, 2))
}

/**
 * The index of the parameter whose text the server could not read, or null. Its number is in the
 * context of the error, whatever the language. After a quote, `$1` belongs to the SQL of a trigger.
 */
function parameterAtFault({ where }: PgError, batch: Batch, width: number): number | null {
  const match = /^[^"$\n]*\$(\d+)/.exec(where ?? "")
  const index = Number(match?.[1] ?? 0) - 1
  return index >= 0 && index < (batch.to - batch.from) * width ? index : null
}

function failureOf(
  { batch, error }: Refusal,
  relation: Relation,
  columns: readonly Column[],
): ImportFailure {
  const parameter = parameterAtFault(error, batch, columns.length)
  const found = parameter === null ? null : batch.from + Math.floor(parameter / columns.length)
  const named = parameter === null ? undefined : columns[parameter % columns.length]
  return {
    ok: false,
    firstRow: (found ?? batch.from) + 1,
    lastRow: (found ?? batch.to - 1) + 1,
    column: named?.name ?? columnOf(error, relation, columns),
    message: sentenceOf(error),
  }
}

/** The columns the error is about, when it tells. */
function columnOf(error: PgError, relation: Relation, columns: readonly Column[]): string | null {
  if (error.column !== null) {
    return error.column
  }
  const key = keyIn(error)
  if (key !== null) {
    const names = key
      .split(", ")
      .map((name) => name.replace(/^"(.*)"$/, "$1").replaceAll('""', '"'))
    const known = names.every((name) => relation.columns.some((column) => column.name === name))
    return known ? names.join(", ") : null
  }
  const type = error.dataType
  // The type is written with its schema when it is not in the search path.
  const typed = columns.filter(
    ({ typeName }) => type !== null && (typeName === type || typeName.endsWith(`.${type}`)),
  )
  return typed.length === 1 ? (typed.at(0)?.name ?? null) : null
}

/** The columns of `Key (a, b)=(1, 2) already exists`, in any language, or null. */
function keyIn({ code, detail }: PgError): string | null {
  return code.startsWith("23") ? (/\(([^()]+)\)=\(/.exec(detail ?? "")?.[1] ?? null) : null
}

/** What the server said, with the values of the key when they are at fault. */
function sentenceOf(error: PgError): string {
  const { message, detail, hint } = error
  const parts = [message, keyIn(error) === null ? null : detail, hint]
  return parts
    .filter((part): part is string => part !== null && part !== "")
    .map((part) => (/[.!?]$/.test(part) ? part : `${part}.`))
    .join(" ")
}
