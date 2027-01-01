// Reads what decides how the rows of a query can be cut into windows: whether `LIMIT` can follow its
// text, and whether it only reads one table, whose key then gives its rows one order.
import type { Dialect } from "../../core/index.ts"
import { type Token, tokenize } from "../../sql/tokenizer.ts"

/** A column that a query sorts its rows by. */
export interface SortedColumn {
  /** As the query writes it, such as `o.total`. */
  readonly name: string
  readonly descending: boolean
}

/** A query of plain columns from one table. */
export interface TableQuery {
  /** What is between `SELECT` and `FROM`: `*`, or names separated by commas. */
  readonly columns: string
  /** The name of the table as the query writes it, such as `shop.orders`. */
  readonly table: string
  /** The same with its alias, as it follows `FROM`. */
  readonly source: string
  /** What the columns of the table can be qualified with: its alias, or its name without the schema. */
  readonly qualifier: string
  /** From `WHERE` on, without the sort. Empty when every row is read. */
  readonly filter: string
  readonly sort: readonly SortedColumn[]
}

/** How a query is written. */
export interface QueryShape {
  /** The query, without the parentheses around the whole of it. */
  readonly text: string
  /** Whether it already says how many rows to give: another `LIMIT` has to go around it. */
  readonly isLimited: boolean
  readonly isSorted: boolean
  /** Null when it does more than read plain columns of one table. */
  readonly tableQuery: TableQuery | null
}

/** What makes one result of several queries. */
const setOperators: ReadonlySet<string> = new Set(["union", "except", "intersect", "minus"])

/** The tokens of a query that count, with the ones at the top level told from the others. */
class Words {
  readonly tokens: readonly Token[]
  readonly #sql: string
  readonly #dialect: Dialect

  constructor(sql: string, dialect: Dialect) {
    this.#sql = sql
    this.#dialect = dialect
    this.tokens = tokenize(sql, dialect).filter(
      ({ kind }) => kind !== "whitespace" && kind !== "line-comment" && kind !== "block-comment",
    )
  }

  at(index: number): string {
    return this.tokens[index]?.text.toLowerCase() ?? ""
  }

  /** The text from a token to the one before another. */
  slice(from: number, to: number): string {
    const first = this.tokens[from]
    const last = this.tokens[to - 1]
    return first === undefined || last === undefined || to <= from
      ? ""
      : this.#sql.slice(first.start, last.end)
  }

  /** The index after the parenthesis that closes the one at `open`. */
  after(open: number): number {
    let depth = 0
    for (let index = open; index < this.tokens.length; index++) {
      const word = this.at(index)
      depth += word === "(" ? 1 : word === ")" ? -1 : 0
      if (depth === 0) {
        return index + 1
      }
    }
    return this.tokens.length
  }

  /** The indexes of the tokens that no parenthesis holds. */
  outside(): number[] {
    const found: number[] = []
    for (let index = 0; index < this.tokens.length; index++) {
      if (this.at(index) === "(") {
        index = this.after(index) - 1
      } else {
        found.push(index)
      }
    }
    return found
  }

  /** The index after the name that starts at `index`, such as `a.b`, or `index` when there is none. */
  afterName(index: number): number {
    let at = index
    while (this.#isName(at)) {
      if (this.at(at + 1) !== ".") {
        return at + 1
      }
      at += 2
    }
    return index
  }

  #isName(index: number): boolean {
    const token = this.tokens[index]
    switch (token?.kind) {
      case "identifier":
      case "quoted-identifier":
        return true
      case "keyword":
        return !this.#dialect.words.isReserved(token.text.toLowerCase())
      default:
        return false
    }
  }
}

/**
 * Reads the shape of one query that can be wrapped (`Statement.wrappable`), or returns null for one
 * that has to run as it is written.
 */
export function readShape(sql: string, dialect: Dialect): QueryShape | null {
  const words = new Words(sql, dialect)
  const count = words.tokens.length
  if (words.at(0) === "(" && words.after(0) === count) {
    return readShape(words.slice(1, count - 1), dialect)
  }
  const outside = words.outside()
  const has = (test: (word: string, next: string) => boolean) =>
    outside.some((index) => test(words.at(index), words.at(index + 1)))
  if (words.at(0) === "(" && !has((word) => setOperators.has(word))) {
    // `(SELECT ... LIMIT 5) ORDER BY a`: MySQL forgets the first limit when a second one follows.
    return null
  }
  return {
    text: sql,
    isLimited: has(
      (word, next) =>
        word === "limit" ||
        (word === "fetch" && (next === "first" || next === "next")) ||
        (word === "offset" && /^[\d?]/.test(next)),
    ),
    isSorted: has((word, next) => word === "order" && next === "by"),
    tableQuery: readTableQuery(words),
  }
}

/** Reads `SELECT a, b FROM c AS d WHERE ... ORDER BY e DESC`, or returns null for anything else. */
function readTableQuery(words: Words): TableQuery | null {
  const count = words.tokens.length
  if (words.at(0) !== "select") {
    return null
  }
  let at = 1
  if (words.at(at) === "*") {
    at++
  } else {
    for (;;) {
      // No alias: a sort could then mean it instead of the column that has the same name.
      const next = words.afterName(at)
      if (next === at) {
        return null
      }
      at = next
      if (words.at(at) !== ",") {
        break
      }
      at++
    }
  }
  const columns = words.slice(1, at)
  if (words.at(at) !== "from") {
    return null
  }
  const start = at + 1
  const afterTable = words.afterName(start)
  if (afterTable === start) {
    return null
  }
  const alias = words.at(afterTable) === "as" ? afterTable + 1 : afterTable
  const afterAlias = words.afterName(alias)
  const end = afterAlias === alias ? afterTable : afterAlias
  const isNamed = end !== afterTable
  if ((!isNamed && alias !== afterTable) || (isNamed && end !== alias + 1)) {
    return null
  }
  const filterEnd = afterFilter(words, end)
  const sort = filterEnd === null ? null : readSort(words, filterEnd)
  if (filterEnd === null || sort === null) {
    return null
  }
  return {
    columns,
    table: words.slice(start, afterTable),
    source: words.slice(start, end),
    qualifier: words.slice(end - 1, end),
    filter: filterEnd === end ? "" : words.slice(end, Math.min(filterEnd, count)),
    sort,
  }
}

/** What can follow the conditions of a query, but for its sort. */
const laterClauses: ReadonlySet<string> = new Set([
  ...["group", "having", "window", "limit", "offset", "fetch", "procedure", "into", "for", "lock"],
  ...setOperators,
])

/** The index where the `WHERE` that starts at `index` ends, or null when more than a sort follows. */
function afterFilter(words: Words, index: number): number | null {
  if (words.at(index) !== "where") {
    return index
  }
  for (const at of words.outside()) {
    if (at <= index) {
      continue
    }
    const word = words.at(at)
    if (word === "order" && words.at(at + 1) === "by") {
      return at
    }
    if (laterClauses.has(word)) {
      return null
    }
  }
  return words.tokens.length
}

/** Reads `ORDER BY a, b DESC` up to the end, or returns null for anything else. */
function readSort(words: Words, index: number): readonly SortedColumn[] | null {
  const count = words.tokens.length
  if (index >= count) {
    return []
  }
  if (words.at(index) !== "order" || words.at(index + 1) !== "by") {
    return null
  }
  const sort: SortedColumn[] = []
  let at = index + 2
  for (;;) {
    const next = words.afterName(at)
    if (next === at) {
      return null
    }
    const name = words.slice(at, next)
    const way = words.at(next)
    const hasWay = way === "asc" || way === "desc"
    sort.push({ name, descending: way === "desc" })
    at = hasWay ? next + 1 : next
    if (at >= count) {
      return sort
    }
    if (words.at(at) !== ",") {
      return null
    }
    at++
  }
}
