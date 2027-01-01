// Finds the table that each column of a result is really from, so that an edit never writes another
// cell. The servers tell it for the tables of the query itself, and not for what comes from a query
// inside it:
//
// - MariaDB gives the alias, so `q` for `SELECT * FROM (SELECT * FROM orders) AS q`. A table can have
//   that name.
// - MySQL gives the table, or its alias when it is joined, and goes through a view.
// - Both give the new name of a column that is renamed there, which can be the one of another column.
//
// So nothing that they say of such a column is used. When the query is only a filter around another
// one, as the interface writes it, the server is asked about that one.
import type { Dialect } from "../../../core/index.ts"
import type { Statement } from "../../../sql/statements.ts"
import { isCommentMark, type Token, tokenize } from "../../../sql/tokenizer.ts"
import { MysqlError } from "../errors.ts"
import type { TextResult } from "./answers.ts"
import type { ColumnPacket } from "./packets.ts"
import type { Session } from "./session.ts"

/** What the text of a query tells of the names that its columns come from. */
export interface QuerySources {
  /** Those that stand for the rows of another query, and not for a table. In lower case. */
  readonly derived: ReadonlySet<string>
  /** The query inside `SELECT * FROM (<query>) AS q WHERE ...`, or null for any other form. */
  readonly inner: string | null
}

/** What a query can start with. */
const queryStarts: ReadonlySet<string> = new Set(["select", "with", "values", "table"])

/** What can follow `SELECT * FROM (<query>) AS q` and leaves its columns as they are. */
const filters: ReadonlySet<string> = new Set(["where", "order", "limit", "for", "lock"])

/** What makes the columns those of several queries, or sends them elsewhere. */
const otherEnds: ReadonlySet<string> = new Set(["union", "except", "intersect", "minus", "into"])

/** The tokens of a query that count, by their position. */
class QueryReader {
  readonly #sql: string
  readonly #dialect: Dialect
  readonly #tokens: readonly Token[]
  readonly #words: readonly string[]
  /** Where each parenthesis that opens is closed. */
  readonly #closing: ReadonlyMap<number, number>
  /** Whether a part of it runs on some servers only. */
  readonly hasExecutedComment: boolean

  constructor(sql: string, dialect: Dialect) {
    this.#sql = sql
    this.#dialect = dialect
    const tokens = tokenize(sql, dialect).filter(
      ({ kind }) => kind !== "whitespace" && kind !== "line-comment" && kind !== "block-comment",
    )
    this.hasExecutedComment = tokens.some(isCommentMark)
    this.#tokens = tokens
    this.#words = tokens.map(({ text }) => text.toLowerCase())
    const closing = new Map<number, number>()
    const open: number[] = []
    for (const [index, word] of this.#words.entries()) {
      if (word === "(") {
        open.push(index)
      } else if (word === ")") {
        const start = open.pop()
        if (start !== undefined) {
          closing.set(start, index)
        }
      }
    }
    this.#closing = closing
  }

  /** Whether it has `{ OJ a LEFT JOIN b }`, which the rest of the program does not read. */
  get hasBraces(): boolean {
    return this.#words.includes("{")
  }

  /** Whether another query is inside it. */
  get hasQueries(): boolean {
    return this.#words.some((_, index) => this.#opensQuery(index))
  }

  /** The names that stand for another query, or for the rows of a function. */
  derivedNames(): ReadonlySet<string> {
    const named = new Set<string>()
    for (const index of this.#words.keys()) {
      // `WITH name (a, b) AS (SELECT ...)`
      const name = this.#nameAt(index)
      const isList = this.#word(index + 1) === "("
      const next = isList ? this.#after(index + 1) : index + 1
      if (name !== null && this.#word(next) === "as" && this.#opensQuery(next + 1)) {
        named.add(name)
      }
    }
    const derived = new Set<string>(named)
    const add = (name: string | null) => {
      if (name !== null) {
        derived.add(name)
      }
    }
    for (const index of this.#words.keys()) {
      if (this.#opensQuery(index)) {
        add(this.#aliasAt(this.#after(index)))
      } else if (this.#word(index) === "json_table" && this.#word(index + 1) === "(") {
        add(this.#aliasAt(this.#after(index + 1)))
      } else if (named.has(this.#nameAt(index) ?? "") && this.#word(index - 1) !== ".") {
        add(this.#aliasAt(index + 1))
      }
    }
    return derived
  }

  /** The query that this one only filters, sorts or cuts, or null. */
  innerQuery(): string | null {
    const starts = ["select", "*", "from"].every((word, index) => this.#word(index) === word)
    const open = starts && this.#opensQuery(3) ? this.#tokens[3] : undefined
    const close = this.#tokens[this.#after(3) - 1]
    if (open === undefined || close === undefined) {
      return null
    }
    const alias = this.#after(3) + (this.#word(this.#after(3)) === "as" ? 1 : 0)
    const next = this.#word(alias + 1)
    if (this.#nameAt(alias) === null || (next !== "" && !filters.has(next))) {
      return null
    }
    let depth = 0
    for (const word of this.#words.slice(alias + 1)) {
      depth += word === "(" ? 1 : word === ")" ? -1 : 0
      if (depth === 0 && otherEnds.has(word)) {
        return null
      }
    }
    return this.#sql.slice(open.end, close.start)
  }

  #word(index: number): string {
    return this.#words[index] ?? ""
  }

  /** What follows the parenthesis that opens at `index`. */
  #after(index: number): number {
    return (this.#closing.get(index) ?? this.#words.length) + 1
  }

  /** Whether the parenthesis at `index` opens a query, which can have others around it. */
  #opensQuery(index: number): boolean {
    if (this.#word(index) !== "(") {
      return false
    }
    let at = index
    while (this.#word(at) === "(") {
      at += 1
    }
    return queryStarts.has(this.#word(at))
  }

  /** The name that `AS name` or `name` gives at `index`, or null. */
  #aliasAt(index: number): string | null {
    return this.#nameAt(this.#word(index) === "as" ? index + 1 : index)
  }

  /** The name at `index` in lower case, without its quotes, or null. */
  #nameAt(index: number): string | null {
    const token = this.#tokens[index]
    const word = this.#word(index)
    switch (token?.kind) {
      case "identifier":
        return word
      case "quoted-identifier":
        return word.slice(1, -1).replaceAll("``", "`")
      case "keyword":
        return this.#dialect.words.isReserved(word) ? null : word
      default:
        return null
    }
  }
}

/** Reads a query, or returns null when it is not clear where its columns come from. */
export function readSources(sql: string, dialect: Dialect): QuerySources | null {
  const reader = new QueryReader(sql, dialect)
  // What such a comment holds can take the place of the name of a query, on some servers only.
  if (reader.hasBraces || (reader.hasExecutedComment && reader.hasQueries)) {
    return null
  }
  return { derived: reader.derivedNames(), inner: reader.innerQuery() }
}

/** Describes a column with another origin. An empty schema stands for none. */
function withOrigin(
  column: ColumnPacket,
  schema: string,
  originalTable: string,
  originalName: string,
): ColumnPacket {
  return {
    schema,
    table: column.table,
    originalTable,
    name: column.name,
    originalName,
    extendedType: column.extendedType,
    charset: column.charset,
    length: column.length,
    type: column.type,
    flags: column.flags,
    decimals: column.decimals,
  }
}

/** A column that no edit can write. */
function computed(column: ColumnPacket): ColumnPacket {
  return withOrigin(column, "", "", "")
}

/**
 * The columns of a query with their true origin: that of a column which cannot be found is empty, as
 * if the query computed it. Nothing runs: the server only reads the query that is filtered.
 */
async function trueColumns(
  session: Session,
  sql: string,
  dialect: Dialect,
  columns: readonly ColumnPacket[],
): Promise<readonly ColumnPacket[]> {
  if (!/[({]/.test(sql)) {
    return columns
  }
  const sources = readSources(sql, dialect)
  if (sources === null) {
    return columns.map(computed)
  }
  const { derived, inner } = sources
  const filtered = inner === null ? null : await columnsOf(session, inner, dialect)
  const isSame =
    filtered?.length === columns.length &&
    columns.every(({ name }, index) => filtered[index]?.name === name)
  if (filtered !== null && isSame) {
    return withOriginsOf(columns, filtered)
  }
  return columns.map((column) =>
    derived.has(column.table.toLowerCase()) ? computed(column) : column,
  )
}

/** The columns that a query would give, or null when the server does not read it. */
async function columnsOf(
  session: Session,
  sql: string,
  dialect: Dialect,
): Promise<readonly ColumnPacket[] | null> {
  let columns: readonly ColumnPacket[]
  try {
    const prepared = await session.prepare(sql)
    session.forget(prepared.id)
    columns = prepared.columns
  } catch (error) {
    if (error instanceof MysqlError) {
      return null
    }
    throw error
  }
  return trueColumns(session, sql, dialect, columns)
}

/** Columns with the origins of others, or computed ones when these are not the same columns. */
function withOriginsOf(
  columns: readonly ColumnPacket[],
  origins: readonly ColumnPacket[],
): readonly ColumnPacket[] {
  const isSame =
    origins.length === columns.length &&
    columns.every(({ name }, index) => origins[index]?.name === name)
  return columns.map((column, index) => {
    const origin = origins[index]
    return isSame && origin !== undefined
      ? withOrigin(column, origin.schema, origin.originalTable, origin.originalName)
      : computed(column)
  })
}

/**
 * Gives the columns of the results of a statement their true origin. Call it once the statement is
 * over and its warnings are read.
 *
 * A procedure does not show its queries, so its columns have none: two of them can be of two rows of
 * one table.
 *
 * @param prepared the columns that the server gave when it prepared the statement, or null when it did
 * not. Once rows wait on the server, they are in a temporary table, and it describes that one: a
 * column that is renamed has its new name for origin, and one of a view has the table behind it.
 */
export async function withTrueOrigins(
  session: Session,
  { kind, text }: Statement,
  dialect: Dialect,
  results: readonly TextResult[],
  prepared: readonly ColumnPacket[] | null,
): Promise<readonly TextResult[]> {
  // What `RETURNING` gives is always of the table that is written.
  if (kind === "insert" || kind === "update" || kind === "delete") {
    return results
  }
  const found: TextResult[] = []
  for (const { columns, rows, affectedRows, warnings, info } of results) {
    const described = prepared === null ? columns : withOriginsOf(columns, prepared)
    found.push({
      columns:
        kind === "select"
          ? await trueColumns(session, text, dialect, described)
          : columns.map(computed),
      rows,
      affectedRows,
      warnings,
      info,
    })
  }
  return found
}
