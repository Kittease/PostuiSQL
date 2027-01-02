import type { Column, Relation } from "../catalog.ts"
import {
  type AppliedChange,
  type ApplyFailure,
  type ApplyOptions,
  type ApplyResult,
  type Assignment,
  applyProblemOf,
  type Change,
  type NewValue,
} from "../change.ts"
import type { Connection, RequestOptions } from "../connection.ts"
import type { DataSource, RowWindow } from "../datasource.ts"
import { ConnectionError, PgError, RefusedError } from "../errors.ts"
import {
  type ImportOptions,
  type ImportResult,
  type RowImport,
  rowsOfSource,
  type SourceImport,
} from "../import.ts"
import type { Field, Notice, ResultSet, Row, Value } from "../result.ts"
import type { Clock, DataService } from "../services.ts"
import {
  type StructureFailure,
  type StructureOptions,
  type StructurePlan,
  type StructureResult,
  uncertainStructure,
} from "../structure.ts"
import { fakeOf } from "./catalog.ts"
import type { FakeConnection } from "./connection.ts"
import type { FakeDatabase, FakeTable } from "./database.ts"
import { follow, Gate } from "./gate.ts"
import { tokenize } from "./tokens.ts"

/** How many rows are kept of a statement that cannot be read in windows. */
const keptRows = 1000

/** How many rows `readAll` gives at a time. */
const readTogether = 20

/** How many rows of an import are written between two reports of its progress. */
const importedTogether = 500

/** Reads and changes the rows of a `FakeDatabase`. */
export class FakeData extends Gate implements DataService {
  /** The changes that were written, one entry for each `apply` that succeeded. */
  readonly applied: (readonly Change[])[] = []
  /** The plans that were run, in order, those that failed or were cancelled included. */
  readonly structurePlans: StructurePlan[] = []
  /** What the next plan gives, once. Null for a success. */
  structureFailure: StructureFailure | null = null
  /** What the plans that succeed say of the settings of the session. */
  structureWarning: string | null = null
  private readonly clock: Clock

  constructor(clock: Clock) {
    super()
    this.clock = clock
  }

  async open(
    connection: Connection,
    sql: string,
    params: readonly Value[] = [],
    options: RequestOptions = {},
  ): Promise<DataSource> {
    const fake = fakeOf(connection)
    await this.pass(options.signal)
    const start = this.clock.now()
    const result = await fake.execute(sql, params, options)
    return new FakeDataSource(fake, this.clock, sql, params, result, this.clock.now() - start)
  }

  /**
   * Checks the original values, `NOT NULL` and the unique keys. Types and foreign keys are not
   * checked: use `failNext` to see how the app reports such an error.
   */
  async apply(
    connection: Connection,
    changes: readonly Change[],
    { signal }: ApplyOptions = {},
  ): Promise<ApplyResult> {
    const fake = fakeOf(connection)
    if (fake.target.readOnly) {
      throw new RefusedError("This profile is read-only. Nothing was written.")
    }
    try {
      await this.pass(signal)
      const result = await fake.inTurn(signal, () =>
        fake.perform(null, signal, () => this.write(fake.database, changes)),
      )
      if (result.ok) {
        this.applied.push([...changes])
      }
      return result
    } catch (error) {
      if (error instanceof PgError && signal?.aborted !== true) {
        return failure(null, error)
      }
      throw error
    }
  }

  /**
   * Checks what `apply` checks. The progress is reported every 500 rows, where `pause` stops the
   * import and `failNext` makes it fail.
   */
  async importRows(
    connection: Connection,
    { relation, columns, rows }: RowImport,
    { signal, onProgress }: ImportOptions = {},
  ): Promise<ImportResult> {
    const fake = fakeOf(connection)
    if (fake.target.readOnly) {
      throw new RefusedError("This profile is read-only. Nothing was imported.")
    }
    const { schema, name } = relation
    const table = fake.database.find(name, schema)
    if (table === null) {
      const message = `relation "${name}" does not exist`
      throw new PgError({ severity: "ERROR", code: "42P01", message })
    }
    const written = [...table.rows]
    for (const [index, row] of rows.entries()) {
      if (index % importedTogether === 0) {
        onProgress?.({ phase: "writing", rows: index })
        await this.pass(signal)
      }
      const values = columns.map(({ name: column }, position): Assignment => {
        return { column, to: { kind: "value", value: row[position] ?? null } }
      })
      const change: Change = { kind: "insert", id: "", relation: { schema, name }, values }
      const outcome = this.writeOne(table.relation, written, change)
      if ("ok" in outcome) {
        const { column, message } = outcome
        return { ok: false, firstRow: index + 1, lastRow: index + 1, column, message }
      }
    }
    table.rows = written
    return { ok: true, count: rows.length }
  }

  /**
   * Sends an empty text instead of the plan: the database stays as it is, and a test that needs the
   * change makes it. `failNext` makes the plan fail without a change, and `pause` makes it wait: that
   * of the connection too, which `drop` can then lose. For a failure that leaves something, set
   * `structureFailure`.
   */
  async changeStructure(
    connection: Connection,
    plan: StructurePlan,
    { signal }: StructureOptions = {},
  ): Promise<StructureResult> {
    const fake = fakeOf(connection)
    if (fake.target.readOnly) {
      throw new RefusedError("This profile is read-only. Nothing was changed.")
    }
    if (fake.transactionState !== "idle") {
      throw new RefusedError(
        "A transaction is open. Run COMMIT or ROLLBACK before you change a table.",
      )
    }
    this.structurePlans.push(plan)
    try {
      await this.pass(signal)
      await fake.query("", { signal })
    } catch (error) {
      if (error instanceof ConnectionError && error.problem === "lost") {
        throw new ConnectionError(error.problem, uncertainStructure)
      }
      if (error instanceof PgError && signal?.aborted !== true) {
        const message = `${error.message}. Nothing was changed.`
        return { ok: false, message, statement: 0, kept: 0, error }
      }
      throw error
    }
    const failure = this.structureFailure
    this.structureFailure = null
    return failure ?? { ok: true, warning: this.structureWarning }
  }

  /** Gives every row of the source to `importRows`. */
  async importSource(
    connection: Connection,
    { relation, columns, source }: SourceImport,
    options: ImportOptions = {},
  ): Promise<ImportResult> {
    const rows = await rowsOfSource(source)
    return this.importRows(connection, { relation, columns, rows }, options)
  }

  private write(database: FakeDatabase, changes: readonly Change[]): ApplyResult {
    // Works on copies, so that nothing is written when a change fails.
    const written = new Map<FakeTable, Row[]>()
    const applied: AppliedChange[] = []
    for (const change of changes) {
      const table = database.find(change.relation.name, change.relation.schema)
      if (table === null) {
        const message = `relation "${change.relation.name}" does not exist`
        return failure(change.id, new PgError({ severity: "ERROR", code: "42P01", message }))
      }
      const rows = written.get(table) ?? [...table.rows]
      written.set(table, rows)
      const outcome = this.writeOne(table.relation, rows, change)
      if ("ok" in outcome) {
        return outcome
      }
      applied.push(outcome)
    }
    for (const [table, rows] of written) {
      table.rows = rows
    }
    return { ok: true, applied }
  }

  /** Changes `rows`, or tells why it cannot. */
  private writeOne(relation: Relation, rows: Row[], change: Change): AppliedChange | ApplyFailure {
    const { columns } = relation
    const position = (name: string) => columns.findIndex((column) => column.name === name)
    const named =
      change.kind === "insert"
        ? change.values.map(({ column }) => column)
        : change.kind === "update"
          ? [...change.key.map(({ column }) => column), ...change.edits.map(({ column }) => column)]
          : change.key.map(({ column }) => column)
    const unknown = named.find((column) => position(column) < 0)
    if (unknown !== undefined) {
      const message = `column "${unknown}" of relation "${relation.name}" does not exist`
      return failure(change.id, new PgError({ severity: "ERROR", code: "42703", message }))
    }

    let at = rows.length
    let values: Value[]
    if (change.kind === "insert") {
      values = columns.map((column, index) => {
        const assignment = change.values.find((one) => one.column === column.name)
        return this.newValue(assignment?.to ?? { kind: "default" }, column, rows, index)
      })
    } else {
      at = rows.findIndex((row) =>
        change.key.every(({ column, value }) => row[position(column)] === value),
      )
      const current = rows[at]
      const key = change.key.map(({ column, value }) => `${column} ${value}`).join(", ")
      if (current === undefined) {
        const message = `The row of ${relation.name} with ${key} no longer exists.`
        return conflict(change.id, message, null)
      }
      const expected =
        change.kind === "delete"
          ? change.original
          : change.edits.map(({ column, from }) => ({ column, value: from }))
      const stale = expected.find(({ column, value }) => current[position(column)] !== value)
      if (stale !== undefined) {
        const message = `${stale.column} of the row of ${relation.name} with ${key} was changed elsewhere.`
        return conflict(change.id, message, stale.column)
      }
      if (change.kind === "delete") {
        rows.splice(at, 1)
        return { changeId: change.id, row: null }
      }
      values = [...current]
      for (const { column, to } of change.edits) {
        const index = position(column)
        values[index] = this.newValue(to, columns[index] as Column, rows, index)
      }
    }
    const violation = this.violation(relation, rows, at, values)
    if (violation !== null) {
      return failure(change.id, violation)
    }
    rows[at] = values
    return {
      changeId: change.id,
      row: columns.map(({ name }, index) => ({ column: name, value: values[index] ?? null })),
    }
  }

  /** Computes what a column receives. */
  private newValue(to: NewValue, column: Column, rows: readonly Row[], index: number): Value {
    if (to.kind === "value") {
      return to.value
    }
    if (column.identity !== null) {
      return String(rows.reduce((max, row) => Math.max(max, Number(row[index])), 0) + 1)
    }
    const sql = column.defaultValue
    if (sql === "now()") {
      const now = new Date(this.clock.now()).toISOString()
      return `${now.slice(0, 10)} ${now.slice(11, 19)}+00`
    }
    if (sql === "true" || sql === "false") {
      return sql.slice(0, 1)
    }
    // A constant, such as 0 or 'pending'::order_status.
    return sql === null ? null : (tokenize(sql)[0]?.text ?? null)
  }

  private violation(
    relation: Relation,
    rows: readonly Row[],
    at: number,
    values: readonly Value[],
  ): PgError | null {
    const { schema, name: table, columns, primaryKey, uniqueKeys } = relation
    const missing = columns.find((column, index) => !column.nullable && values[index] === null)
    if (missing !== undefined) {
      const { name: column } = missing
      const message = `null value in column "${column}" of relation "${table}" violates not-null constraint`
      return new PgError({ severity: "ERROR", code: "23502", message, schema, table, column })
    }
    for (const key of primaryKey === null ? uniqueKeys : [primaryKey, ...uniqueKeys]) {
      const positions = key.columns.map((name) => columns.findIndex((one) => one.name === name))
      const taken = rows.some(
        (row, index) =>
          index !== at &&
          positions.every((one) => values[one] !== null && row[one] === values[one]),
      )
      if (taken) {
        const written = positions.map((one) => values[one]).join(", ")
        return new PgError({
          severity: "ERROR",
          code: "23505",
          message: `duplicate key value violates unique constraint "${key.name}"`,
          detail: `Key (${key.columns.join(", ")})=(${written}) already exists.`,
          schema,
          table,
          constraint: key.name,
        })
      }
    }
    return null
  }
}

function conflict(changeId: string, message: string, column: string | null): ApplyFailure {
  return { ok: false, changeId, problem: "conflict", message, column, error: null }
}

function failure(changeId: string | null, error: PgError): ApplyFailure {
  const problem = applyProblemOf(error)
  return { ok: false, changeId, problem, message: error.message, column: error.column, error }
}

function closedError(): ConnectionError {
  return new ConnectionError("closed", "This result is closed. Run the statement again.")
}

/** Runs its statement again for each window, except when it can only run once. */
class FakeDataSource implements DataSource {
  readonly sql: string
  readonly fields: readonly Field[]
  readonly command: string | null
  readonly notices: readonly Notice[]
  readonly truncated: boolean
  lastDurationMs: number
  private readonly connection: FakeConnection
  private readonly clock: Clock
  private readonly params: readonly Value[]
  /** The rows of a statement that ran once, or null when rows are read in windows. */
  private kept: readonly Row[] | null
  private readonly closing = new AbortController()

  constructor(
    connection: FakeConnection,
    clock: Clock,
    sql: string,
    params: readonly Value[],
    first: ResultSet,
    durationMs: number,
  ) {
    const windowed = ["select", "table", "values", "with"].includes(tokenize(sql)[0]?.text ?? "")
    this.connection = connection
    this.clock = clock
    this.sql = sql
    this.params = params
    this.fields = first.fields
    this.notices = first.notices
    this.command = windowed ? null : first.command
    this.kept = windowed ? null : first.rows.slice(0, keptRows)
    this.truncated = !windowed && first.rows.length > keptRows
    this.lastDurationMs = durationMs
  }

  async fetch(offset: number, limit: number, options: RequestOptions = {}): Promise<RowWindow> {
    const start = this.clock.now()
    const rows = await this.rows(options)
    if (this.kept === null) {
      this.lastDurationMs = this.clock.now() - start
    }
    return { offset, rows: rows.slice(offset, offset + limit) }
  }

  /** The estimate of the catalog when the statement reads a whole table, or the true count. */
  async estimateCount(options: RequestOptions = {}): Promise<number | null> {
    const rows = await this.rows(options)
    const oid = this.fields[0]?.tableOid
    const table = this.connection.database.tables.find(({ relation }) => relation.oid === oid)
    const whole = table !== undefined && table.rows.length === rows.length
    return (whole ? table.relation.estimatedRows : null) ?? rows.length
  }

  async countRows(options: RequestOptions = {}): Promise<number> {
    return (await this.rows(options)).length
  }

  refresh(update: (row: Row) => Row | null): void {
    if (this.kept !== null) {
      this.kept = this.kept.map(update).filter((row) => row !== null)
    }
  }

  async readAll(
    take: (rows: readonly Row[]) => Promise<void>,
    options: RequestOptions = {},
  ): Promise<void> {
    if (this.closing.signal.aborted) {
      throw closedError()
    }
    if (this.kept !== null) {
      await take(this.kept)
      return
    }
    const controller = new AbortController()
    const unfollow = [follow(controller, this.closing.signal), follow(controller, options.signal)]
    const { signal } = controller
    try {
      const portal = await this.connection.openPortal(this.sql, this.params, { signal })
      try {
        let done = false
        while (!done) {
          const page = await portal.fetch(readTogether, { signal })
          await take(page.rows)
          done = page.done
        }
      } finally {
        await portal.close()
      }
    } finally {
      for (const stop of unfollow) {
        stop()
      }
    }
  }

  async close(): Promise<void> {
    this.closing.abort()
  }

  private async rows(options: RequestOptions): Promise<readonly Row[]> {
    if (this.closing.signal.aborted) {
      throw closedError()
    }
    if (this.kept !== null) {
      return this.kept
    }
    const controller = new AbortController()
    const unfollow = [follow(controller, this.closing.signal), follow(controller, options.signal)]
    try {
      const result = await this.connection.execute(this.sql, this.params, {
        signal: controller.signal,
        timeoutMs: options.timeoutMs,
      })
      return result.rows
    } finally {
      for (const stop of unfollow) {
        stop()
      }
    }
  }
}
