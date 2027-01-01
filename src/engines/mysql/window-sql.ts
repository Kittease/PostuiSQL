// Writes the statements that read a query a window at a time. The servers promise no order between
// rows that a sort finds equal, and change it with the `LIMIT`: two windows would then show a row
// twice and another one never. So the rows of one table are also sorted by its key, and any other
// query that the server has to sort is sorted whole for each window.
//
// - `LIMIT` is added after the text of the query. In `SELECT * FROM (...)`, MariaDB can forget the
//   sort that is inside.
// - Inside parentheses, MySQL forgets a `LIMIT` when another one follows, so a query that has one goes
//   in a query around it.
import type { Dialect } from "../../core/index.ts"
import type { QueryShape, SortedColumn, TableQuery } from "./query-shape.ts"

/** How a window is read. */
export type WindowForm =
  /** The query, and a `LIMIT` after it. */
  | "limited"
  /** All its rows are sorted, then the window is taken among them. */
  | "sorted"
  /** As `sorted`, for a query that has its own `LIMIT`. */
  | "inside"
  /** The keys of the window first, then their rows: the others are never read whole. */
  | "keys"

/** More rows than any table, for a server that only keeps a sort when it comes with a limit. */
const everyRow = "18446744073709551615"

/** The first version that has `WITH`, for MySQL. MariaDB has it from its first version that we accept. */
const firstWithNames = 80_001

/** The query around the rows of another one. */
const rowsName = "postuisql_rows"

/** The name that we give to a column, whatever its own one. */
const numbered = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) => `postuisql_${prefix}${index + 1}`)

/** The statements for the windows, the count and the whole of a query. */
export class WindowSql {
  /** The query, in an order that is the same each time when its table has a key. */
  readonly text: string
  /** Whether its rows have one order only, which a key gives them. */
  readonly isOrdered: boolean
  readonly #shape: QueryShape
  readonly #key: readonly string[]
  readonly #dialect: Dialect
  readonly #hasNames: boolean

  /**
   * @param key the columns of the primary key of the table that the query reads, or none.
   * @param version that of the server, as `ServerInfo.versionNumber`.
   */
  constructor(shape: QueryShape, key: readonly string[], dialect: Dialect, version: number) {
    const { tableQuery } = shape
    // With conditions and no sort, the order of the index that finds the rows is the fast one.
    const isOrdered =
      tableQuery !== null &&
      key.length > 0 &&
      (tableQuery.filter === "" || tableQuery.sort.length > 0)
    this.#shape = shape
    this.#key = key
    this.#dialect = dialect
    this.#hasNames = version >= firstWithNames
    this.isOrdered = isOrdered
    this.text = isOrdered ? this.#ordered(tableQuery) : shape.text
  }

  /** The form of the first window, before the server told how it reads the query. */
  get firstForm(): WindowForm {
    return this.#shape.isLimited ? "inside" : "limited"
  }

  /** Reads a window. `count` is how many columns the query gives, or null when it is not known. */
  window(form: WindowForm, offset: number, limit: number, count: number | null): string {
    const range = `LIMIT ${limit} OFFSET ${offset}`
    const { tableQuery } = this.#shape
    if (form === "keys" && tableQuery !== null && offset > 0) {
      return this.#byKeys(tableQuery, range)
    }
    switch (form) {
      case "limited":
      case "keys":
        return `${this.text}\n${range}`
      case "sorted":
        return this.#around(`${this.text}\nLIMIT ${everyRow}`, "*", count, ` ${range}`)
      case "inside":
        return this.#around(this.text, "*", count, ` ${range}`)
    }
  }

  /** Counts the rows. */
  count(count: number): string {
    return this.#around(this.#shape.text, "count(*)", count, "")
  }

  /** Reads every row, in the order of the windows of this form. */
  whole(form: WindowForm): string {
    return form === "sorted" ? `${this.text}\nLIMIT ${everyRow}` : this.text
  }

  /**
   * Puts a query around another one. Its columns get names of ours when their count is known: two
   * columns of a join can have the same one, which is refused there.
   */
  #around(text: string, columns: string, count: number | null, after: string): string {
    return count !== null && this.#hasNames
      ? `WITH ${rowsName} (${numbered("c", count).join(", ")}) AS (\n${text}\n) SELECT ${columns} FROM ${rowsName}${after}`
      : `SELECT ${columns} FROM (\n${text}\n) AS ${rowsName}${after}`
  }

  /** The query of one table, with its key after what it is sorted by. */
  #ordered(query: TableQuery): string {
    const { columns, source, filter } = query
    const where = filter === "" ? "" : `\n${filter}`
    return `SELECT ${columns} FROM ${source}${where}\nORDER BY ${this.#order(query)}`
  }

  #order({ sort, qualifier }: TableQuery): string {
    // The same way as the last column, so that an index on it can still give the order.
    const way = wayOf(sort.at(-1))
    return [
      ...sort.map((one) => `${one.name}${wayOf(one)}`),
      ...this.#missingKey(sort).map((column) => `${qualifier}.${column}${way}`),
    ].join(", ")
  }

  /** The columns of the key that the query does not sort by: the server would sort for nothing. */
  #missingKey(sort: readonly SortedColumn[]): string[] {
    const sorted = new Set(sort.map(({ name }) => lastPart(name)))
    return this.#key
      .filter((column) => !sorted.has(column.toLowerCase()))
      .map((column) => this.#dialect.quoteIdentifier(column))
  }

  #byKeys(query: TableQuery, range: string): string {
    const { columns, source, qualifier, filter } = query
    const keys = this.#key.map((column) => `${qualifier}.${this.#dialect.quoteIdentifier(column)}`)
    const names = numbered("k", keys.length)
    const where = filter === "" ? "" : ` ${filter}`
    const order = this.#order(query)
    const selected = keys.map((key, index) => `${key} AS ${names[index] ?? ""}`).join(", ")
    const same = keys.map((key, index) => `${key} = ${rowsName}.${names[index] ?? ""}`)
    return [
      `SELECT ${columns === "*" ? `${qualifier}.*` : columns} FROM (`,
      `SELECT ${selected} FROM ${source}${where} ORDER BY ${order} ${range}`,
      // In this order: the server could otherwise read the whole table, beside these few keys.
      `) AS ${rowsName} STRAIGHT_JOIN ${source} ON ${same.join(" AND ")}`,
      `ORDER BY ${order}`,
    ].join("\n")
  }
}

function wayOf(column: SortedColumn | undefined): string {
  return column?.descending === true ? " DESC" : ""
}

/** The name of a column without its table and its quotes, in lower case. */
function lastPart(name: string): string {
  const quoted = /`((?:[^`]|``)*)`$/.exec(name)?.[1]
  const last = quoted?.replaceAll("``", "`") ?? name.slice(name.lastIndexOf(".") + 1)
  return last.trim().toLowerCase()
}
