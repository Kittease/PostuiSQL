// A source for the tests of the grid: as many rows as they want, made when they are read.

import { Gate } from "../../core/fakes/gate.ts"
import { computedField } from "../../core/fakes/index.ts"
import type {
  DataSource,
  Field,
  Notice,
  RequestOptions,
  Row,
  RowWindow,
  Value,
} from "../../core/index.ts"
import { columnOf, type GridColumn } from "./columns.ts"

/** The value of a cell of a `SyntheticSource`, which tells where it is. */
export function valueAt(row: number, column: number): string {
  return `r${row}c${column}`
}

/**
 * Rows whose values tell their place. It records what is asked, and `pause` and `failNext` decide
 * when it answers. `rowCount` can change while it is read, as in a real table.
 */
export class SyntheticSource extends Gate implements DataSource {
  readonly sql = ""
  readonly command: string | null = null
  readonly notices: readonly Notice[] = []
  readonly truncated = false
  readonly lastDurationMs = 0
  readonly fields: readonly Field[]
  /** The offsets of the windows that were asked, in order. */
  readonly offsets: number[] = []
  /** The offsets of the requests that were cancelled. */
  readonly cancelled: number[] = []
  /** How many times the rows were counted. */
  counts = 0
  closed = false
  /** What `refresh` was last given, or null before. */
  update: ((row: Row) => Row | null) | null = null
  /** How many rows there are now. */
  rowCount: number
  /** How many rows were removed before the first one since the start: the others moved up. */
  removed = 0
  private readonly content: (row: number, column: number) => Value

  /** `content` gives the value of each cell. Without it, a value tells its place. */
  constructor(
    rowCount: number,
    columnCount: number,
    content: (row: number, column: number) => Value = valueAt,
  ) {
    super()
    this.content = content
    this.rowCount = rowCount
    this.fields = Array.from({ length: columnCount }, (_, index) => computedField(`c${index}`))
  }

  async fetch(offset: number, limit: number, options: RequestOptions = {}): Promise<RowWindow> {
    this.offsets.push(offset)
    options.signal?.addEventListener("abort", () => this.cancelled.push(offset))
    await this.pass(options.signal)
    const length = Math.max(0, Math.min(limit, this.rowCount - offset))
    const rows = Array.from(
      { length },
      (_, index): Row =>
        this.fields.map(
          (_field, column): Value => this.content(this.removed + offset + index, column),
        ),
    )
    return { offset, rows }
  }

  async readAll(
    take: (rows: readonly Row[]) => Promise<void>,
    options: RequestOptions = {},
  ): Promise<void> {
    for (let offset = 0; offset < this.rowCount; offset += 1000) {
      const { rows } = await this.fetch(offset, 1000, options)
      await take(rows)
    }
  }

  async estimateCount(): Promise<number | null> {
    return null
  }

  async countRows(options: RequestOptions = {}): Promise<number> {
    this.counts++
    await this.pass(options.signal)
    return this.rowCount
  }

  refresh(update: (row: Row) => Row | null): void {
    this.update = update
  }

  async close(): Promise<void> {
    this.closed = true
  }
}

/** Columns of text for the fields of a source. */
export function plainColumns(source: DataSource): GridColumn[] {
  return source.fields.map(({ name }) => columnOf(name, "text", { primary: false, foreign: false }))
}
