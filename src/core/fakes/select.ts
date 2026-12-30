import { PgError } from "../errors.ts"
import type { Field, ResultSet, Row, Value } from "../result.ts"
import { columnField, computedField, type FakeDatabase } from "./database.ts"
import type { Token } from "./tokens.ts"

const numericTypes = new Set([20, 21, 23, 26, 700, 701, 1700])
const textType = 25
const booleanType = 16

/** Rows being read, with the names their columns can be qualified with. */
interface Source {
  readonly names: readonly string[]
  readonly fields: readonly Field[]
  readonly rows: readonly Row[]
}

/** Something that has a value for each row. */
interface Expression {
  readonly field: Field
  read(row: Row): Value
}

/** A condition. Null means unknown, as in SQL. */
type Condition = (row: Row) => boolean | null

/** Compares two values of a type: negative, zero or positive. */
function compare(typeOid: number, a: string, b: string): number {
  if (numericTypes.has(typeOid)) {
    return Number(a) - Number(b)
  }
  return a < b ? -1 : a > b ? 1 : 0
}

function error(code: string, message: string, position: number, hint: string | null = null) {
  return new PgError({ severity: "ERROR", code, message, position, hint })
}

/** The error for a statement that is valid SQL but too much for the fakes. */
export function unsupported(position: number): PgError {
  return error(
    "0A000",
    "The fake database does not understand this statement.",
    position,
    "Prepare its result with FakeDatabase.respond.",
  )
}

/** Words that end a table or column expression, so they are never read as an alias. */
const reserved = new Set(
  "from where order group having limit offset union intersect except join inner left right full cross on and or not is in like ilike asc desc nulls as".split(
    " ",
  ),
)

/** Runs the `SELECT` statements the fakes understand. */
class Select {
  private readonly database: FakeDatabase
  private readonly sql: string
  private readonly tokens: readonly Token[]
  private readonly params: readonly Value[]
  private at = 0

  constructor(
    database: FakeDatabase,
    sql: string,
    tokens: readonly Token[],
    params: readonly Value[],
  ) {
    this.database = database
    this.sql = sql
    this.tokens = tokens
    this.params = params
  }

  run(): { fields: readonly Field[]; rows: readonly Row[] } {
    const result = this.query()
    if (this.at < this.tokens.length) {
      throw this.unexpected()
    }
    return result
  }

  private query(): { fields: readonly Field[]; rows: readonly Row[] } {
    if (this.word("table")) {
      const source = this.relation()
      return { fields: source.fields, rows: source.rows }
    }
    if (!this.word("select")) {
      throw this.unexpected()
    }
    // The list names columns of a source that comes after it, so the source is read first.
    const listAt = this.at
    this.skipList()
    const source: Source = this.word("from") ? this.source() : { names: [], fields: [], rows: [[]] }
    const tailAt = this.at
    this.at = listAt
    const list = this.list(source)
    this.at = tailAt
    return this.tail(source, list)
  }

  /** Reads `WHERE`, `ORDER BY`, `LIMIT` and `OFFSET`, then computes the result. */
  private tail(source: Source, list: readonly Expression[] | null) {
    let rows = [...source.rows]
    if (this.word("where")) {
      const condition = this.or(source)
      rows = rows.filter((row) => condition(row) === true)
    }
    if (this.word("order")) {
      this.expectWord("by")
      rows = this.sort(source, list, rows)
    }
    let limit: number | null = null
    let offset = 0
    for (;;) {
      if (this.word("limit")) {
        limit = this.word("all") ? null : this.count()
      } else if (this.word("offset")) {
        offset = this.count()
      } else {
        break
      }
    }
    // A null list is count(*), which turns all the rows into one.
    const fields =
      list === null ? [computedField("count", 20)] : list.map((expression) => expression.field)
    const values: Row[] =
      list === null
        ? [[String(rows.length)]]
        : rows.map((row) => list.map((expression) => expression.read(row)))
    return {
      fields,
      rows: values.slice(offset, limit === null ? undefined : offset + limit),
    }
  }

  private sort(source: Source, list: readonly Expression[] | null, rows: Row[]): Row[] {
    const keys: { by: Expression; descending: boolean; nullsFirst: boolean }[] = []
    do {
      const by = this.sortKey(source, list)
      const descending = this.word("desc")
      if (!descending) {
        this.word("asc")
      }
      let nullsFirst = descending
      if (this.word("nulls")) {
        nullsFirst = this.word("first")
        if (!nullsFirst) {
          this.expectWord("last")
        }
      }
      keys.push({ by, descending, nullsFirst })
    } while (this.symbol(","))
    return rows.sort((left, right) => {
      for (const { by, descending, nullsFirst } of keys) {
        const a = by.read(left)
        const b = by.read(right)
        if (a === null || b === null) {
          if (a !== b) {
            return (a === null) === nullsFirst ? -1 : 1
          }
          continue
        }
        const order = compare(by.field.typeOid, a, b)
        if (order !== 0) {
          return descending ? -order : order
        }
      }
      return 0
    })
  }

  /** Reads a sort key: a column, or the position of one in the list. */
  private sortKey(source: Source, list: readonly Expression[] | null): Expression {
    const token = this.peek()
    if (token?.kind !== "number") {
      return this.column(source)
    }
    this.at++
    const expression = list?.[Number(token.text) - 1]
    if (expression === undefined) {
      const message = `ORDER BY position ${token.text} is not in select list`
      throw error("42P10", message, token.start + 1)
    }
    return expression
  }

  /** Moves to the `FROM` of this query, or to its end. */
  private skipList(): void {
    let depth = 0
    for (; this.at < this.tokens.length; this.at++) {
      const token = this.tokens[this.at] as Token
      if (token.kind === "symbol" && token.text === "(") {
        depth++
      } else if (token.kind === "symbol" && token.text === ")") {
        if (depth === 0) {
          return
        }
        depth--
      } else if (depth === 0 && token.kind === "word" && token.text === "from") {
        return
      }
    }
  }

  /** Reads what is selected. Returns null for `count(*)`. */
  private list(source: Source): Expression[] | null {
    if (this.peek()?.text === "count" && this.peek(1)?.text === "(") {
      this.at += 2
      this.expectSymbol("*")
      this.expectSymbol(")")
      this.endOfList()
      return null
    }
    const list: Expression[] = []
    do {
      const star = this.star(source)
      if (star !== null) {
        list.push(...star)
        continue
      }
      const token = this.peek()
      const isValue = token !== undefined && this.isValue(token)
      const expression = isValue ? this.value(null) : this.column(source)
      const alias = this.alias()
      list.push({
        field: alias === null ? expression.field : renamed(expression.field, alias),
        read: expression.read,
      })
    } while (this.symbol(","))
    this.endOfList()
    return list
  }

  private endOfList(): void {
    const token = this.peek()
    if (token !== undefined && token.text !== "from" && token.text !== ")") {
      throw this.unexpected()
    }
  }

  /** Reads `*` or `name.*`. */
  private star(source: Source): Expression[] | null {
    if (this.symbol("*")) {
      return this.everyColumn(source)
    }
    if (this.peek(1)?.text === "." && this.peek(2)?.text === "*") {
      this.qualifier(source)
      this.at += 2
      return this.everyColumn(source)
    }
    return null
  }

  private everyColumn(source: Source): Expression[] {
    return source.fields.map((field, index) => ({ field, read: (row) => row[index] ?? null }))
  }

  private source(): Source {
    if (!this.symbol("(")) {
      return this.relation()
    }
    const inner = this.prepared() ?? this.query()
    this.expectSymbol(")")
    const alias = this.alias()
    return { names: alias === null ? [] : [alias], fields: inner.fields, rows: inner.rows }
  }

  /** Uses the prepared result of a sub-select, if there is one. */
  private prepared(): ResultSet | null {
    const first = this.peek()
    let depth = 0
    for (let index = this.at; index < this.tokens.length; index++) {
      const token = this.tokens[index] as Token
      if (token.kind !== "symbol") {
        continue
      }
      if (token.text === "(") {
        depth++
      } else if (token.text === ")" && depth-- === 0) {
        const answer = this.database.answerFor(this.sql.slice(first?.start, token.start))
        if (answer !== null) {
          this.at = index
        }
        return answer
      }
    }
    return null
  }

  private relation(): Source {
    const start = this.peek()
    let name = this.name()
    let schema: string | undefined
    if (this.symbol(".")) {
      schema = name
      name = this.name()
    }
    const table = this.database.find(name, schema)
    if (table === null) {
      const written = schema === undefined ? name : `${schema}.${name}`
      const message = `relation "${written}" does not exist`
      throw error("42P01", message, (start?.start ?? 0) + 1)
    }
    const { relation, rows } = table
    return {
      names: [this.alias() ?? name],
      fields: relation.columns.map((column) => columnField(relation, column)),
      rows,
    }
  }

  private alias(): string | null {
    if (this.word("as")) {
      return this.name()
    }
    const token = this.peek()
    if (token?.kind === "quoted" || (token?.kind === "word" && !reserved.has(token.text))) {
      return this.name()
    }
    return null
  }

  private qualifier(source: Source): void {
    const token = this.peek()
    const name = this.name()
    if (!source.names.includes(name)) {
      const message = `missing FROM-clause entry for table "${name}"`
      throw error("42P01", message, (token?.start ?? 0) + 1)
    }
  }

  private column(source: Source): Expression {
    if (this.peek(1)?.text === ".") {
      this.qualifier(source)
      this.at++
    }
    const token = this.peek()
    const name = this.name()
    if (this.peek()?.text === "(") {
      throw unsupported((token?.start ?? 0) + 1)
    }
    const index = source.fields.findIndex((field) => field.name === name)
    const field = source.fields[index]
    if (field === undefined) {
      throw error("42703", `column "${name}" does not exist`, (token?.start ?? 0) + 1)
    }
    this.cast()
    return { field, read: (row) => row[index] ?? null }
  }

  private or(source: Source): Condition {
    let left = this.and(source)
    while (this.word("or")) {
      const a = left
      const b = this.and(source)
      left = (row) => {
        const values = [a(row), b(row)]
        return values.includes(true) ? true : values.includes(null) ? null : false
      }
    }
    return left
  }

  private and(source: Source): Condition {
    let left = this.not(source)
    while (this.word("and")) {
      const a = left
      const b = this.not(source)
      left = (row) => {
        const values = [a(row), b(row)]
        return values.includes(false) ? false : values.includes(null) ? null : true
      }
    }
    return left
  }

  private not(source: Source): Condition {
    if (this.word("not")) {
      return negate(this.not(source))
    }
    if (this.symbol("(")) {
      const condition = this.or(source)
      this.expectSymbol(")")
      return condition
    }
    return this.comparison(source)
  }

  private comparison(source: Source): Condition {
    const left = this.column(source)
    const type = left.field.typeOid
    if (this.word("is")) {
      const not = this.word("not")
      this.expectWord("null")
      return (row) => (left.read(row) === null) !== not
    }
    const not = this.word("not")
    if (this.word("in")) {
      this.expectSymbol("(")
      const values: Expression[] = []
      do {
        values.push(this.value(type))
      } while (this.symbol(","))
      this.expectSymbol(")")
      const found: Condition = (row) => {
        const matches = values.map((value) => equal(type, left.read(row), value.read(row)))
        return matches.includes(true) ? true : matches.includes(null) ? null : false
      }
      return not ? negate(found) : found
    }
    const insensitive = this.word("ilike")
    if (insensitive || this.word("like")) {
      const like = this.like(left, this.value(textType), insensitive)
      return not ? negate(like) : like
    }
    if (not) {
      throw this.unexpected()
    }
    const operator = this.peek()
    if (
      operator?.kind !== "symbol" ||
      !["=", "<>", "!=", "<", "<=", ">", ">="].includes(operator.text)
    ) {
      if (type === booleanType) {
        return (row) => equal(type, left.read(row), "t")
      }
      throw this.unexpected()
    }
    this.at++
    const token = this.peek()
    const right =
      token !== undefined && this.isValue(token) ? this.value(type) : this.column(source)
    return (row) => {
      const a = left.read(row)
      const b = right.read(row)
      if (a === null || b === null) {
        return null
      }
      const order = compare(type, a, b)
      switch (operator.text) {
        case "=":
          return order === 0
        case "<":
          return order < 0
        case "<=":
          return order <= 0
        case ">":
          return order > 0
        case ">=":
          return order >= 0
        default:
          return order !== 0
      }
    }
  }

  private like(left: Expression, right: Expression, insensitive: boolean): Condition {
    return (row) => {
      const value = left.read(row)
      const wanted = right.read(row)
      if (value === null || wanted === null) {
        return null
      }
      const source = wanted
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replaceAll("%", ".*")
        .replaceAll("_", ".")
      return new RegExp(`^${source}$`, insensitive ? "is" : "s").test(value)
    }
  }

  private isValue(token: Token): boolean {
    return (
      token.kind === "string" ||
      token.kind === "number" ||
      token.kind === "param" ||
      (token.kind === "word" && ["null", "true", "false"].includes(token.text))
    )
  }

  /** Reads a constant or a parameter. A type is given when it is compared with a column. */
  private value(typeOid: number | null): Expression {
    const token = this.peek()
    if (token === undefined || !this.isValue(token)) {
      throw this.unexpected()
    }
    this.at++
    let value: Value = token.text
    let ownType = textType
    if (token.kind === "param") {
      const param = this.params[Number(token.text) - 1]
      if (param === undefined) {
        throw error("08P01", `there is no parameter $${token.text}`, token.start + 1)
      }
      value = param
    } else if (token.kind === "number") {
      ownType = token.text.includes(".") ? 1700 : 23
    } else if (token.kind === "word") {
      ownType = token.text === "null" ? textType : booleanType
      value = token.text === "null" ? null : token.text
    }
    if ((typeOid ?? ownType) === booleanType && value !== null) {
      value = value.toLowerCase().startsWith("t") ? "t" : "f"
    }
    this.cast()
    return { field: computedField("?column?", ownType), read: () => value }
  }

  /** Skips casts such as `::numeric(10,2)` or `::text[]`: values are compared as their column. */
  private cast(): void {
    while (this.symbol("::")) {
      this.name()
      if (this.symbol("(")) {
        while (!this.symbol(")")) {
          if (this.at++ >= this.tokens.length) {
            throw this.unexpected()
          }
        }
      }
      if (this.symbol("[")) {
        this.expectSymbol("]")
      }
    }
  }

  private count(): number {
    const token = this.peek()
    const count = Number(this.value(null).read([]))
    if (!Number.isInteger(count) || count < 0) {
      throw error("22023", "LIMIT and OFFSET need a positive integer", (token?.start ?? 0) + 1)
    }
    return count
  }

  private peek(ahead = 0): Token | undefined {
    return this.tokens[this.at + ahead]
  }

  private word(text: string): boolean {
    const token = this.peek()
    if (token?.kind !== "word" || token.text !== text) {
      return false
    }
    this.at++
    return true
  }

  private symbol(text: string): boolean {
    const token = this.peek()
    if (token?.kind !== "symbol" || token.text !== text) {
      return false
    }
    this.at++
    return true
  }

  private expectWord(text: string): void {
    if (!this.word(text)) {
      throw this.unexpected()
    }
  }

  private expectSymbol(text: string): void {
    if (!this.symbol(text)) {
      throw this.unexpected()
    }
  }

  private name(): string {
    const token = this.peek()
    if (token?.kind !== "quoted" && (token?.kind !== "word" || reserved.has(token.text))) {
      throw this.unexpected()
    }
    this.at++
    return token.text
  }

  /** The error for the token at hand: valid SQL we do not support, or a mistake. */
  private unexpected(): PgError {
    const token = this.peek()
    if (token === undefined) {
      return error("42601", "syntax error at end of input", this.sql.length + 1)
    }
    if (token.kind === "word" || token.text === "(") {
      return unsupported(token.start + 1)
    }
    const written = this.sql.slice(token.start, token.end)
    return error("42601", `syntax error at or near "${written}"`, token.start + 1)
  }
}

function renamed(field: Field, name: string): Field {
  const { typeOid, typeModifier, tableOid, columnNumber } = field
  return { name, typeOid, typeModifier, tableOid, columnNumber }
}

function equal(typeOid: number, a: Value, b: Value): boolean | null {
  return a === null || b === null ? null : compare(typeOid, a, b) === 0
}

function negate(condition: Condition): Condition {
  return (row) => {
    const value = condition(row)
    return value === null ? null : !value
  }
}

/**
 * Runs one `SELECT` or `TABLE` statement on a fake database.
 *
 * Understands one relation or sub-select, a list of columns, constants or `count(*)`, `WHERE`
 * with comparisons, `IS NULL`, `IN`, `LIKE`, `AND`, `OR` and `NOT`, then `ORDER BY`, `LIMIT`
 * and `OFFSET`. Anything else needs a prepared answer.
 *
 * @param sql the text the tokens were cut from, for the positions in errors.
 */
export function runSelect(
  database: FakeDatabase,
  sql: string,
  tokens: readonly Token[],
  params: readonly Value[],
): ResultSet {
  const { fields, rows } = new Select(database, sql, tokens, params).run()
  return { fields, rows, command: `SELECT ${rows.length}`, rowCount: rows.length, notices: [] }
}
