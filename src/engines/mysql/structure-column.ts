// The definition of a column of MySQL and MariaDB: a new one, and one that changes. `MODIFY COLUMN` takes
// a whole definition and forgets what it does not repeat, so that one comes from `SHOW CREATE TABLE`.
import {
  type Column,
  type ColumnEdits,
  type Dialect,
  type NewColumn,
  RefusedError,
  type RelationRef,
  type ServerInfo,
} from "../../core/index.ts"
import { unquote } from "../../sql/completion-scope.ts"
import { fragmentProblem } from "../../sql/fragment.ts"
import {
  type ColumnPart,
  columnWith,
  type Place,
  readTableStatement,
  removeConstraint,
  type TableStatement,
} from "../../sql/table-statement.ts"
import { readTokens, tokenize } from "../../sql/tokenizer.ts"
import { keepsChecks } from "./catalog-snapshot.ts"
import type { CatalogSource } from "./catalog-texts.ts"
import { quoteLiteral } from "./literal.ts"
import { type Ask, isTable } from "./structure-names.ts"
import { classOf, type TypeClass, typeNumberOf } from "./type-numbers.ts"

/** SQL that the user typed, which must not reach past its place. `what` names it in the refusal. */
export function typed(sql: string, what: string, dialect: Dialect): string {
  const problem = fragmentProblem(sql, dialect)
  if (problem !== null) {
    throw new RefusedError(`Check ${what}. ${problem}`)
  }
  return sql.trim()
}

/** What the servers take as a default without parentheses: a literal, or the time of now. */
const plainDefault =
  /^(?:[-+]?[\d.]+(?:e[-+]?\d+)?|0x[\da-f]+|null|true|false|(?:current_timestamp|now|localtime|localtimestamp)(?:\s*\(\s*\d*\s*\))?)$/i

/** The types of MySQL whose default can only be NULL or an expression. */
const expressionOnly = /^(?:(?:tiny|medium|long)?(?:text|blob)|json)\b/i

/**
 * Writes a default as the server takes it: in parentheses when it is an expression, as `(uuid())`. The
 * Structure tab shows it without them.
 */
function defaultSql(sql: string, type: string, { dialect, isMariaDb }: CatalogSource): string {
  const tokens = readTokens(sql, 0, "(", () => false, dialect)
  const isString = tokens.length === 1 && tokens[0]?.kind === "string"
  if (
    (isString || plainDefault.test(sql)) &&
    (isMariaDb || !expressionOnly.test(type) || /^null$/i.test(sql))
  ) {
    return sql
  }
  let depth = 0
  const isWrapped = tokens.every(({ text }, index) => {
    depth += text === "(" ? 1 : text === ")" ? -1 : 0
    return depth > 0 || index === tokens.length - 1
  })
  return isWrapped && sql.startsWith("(") ? sql : `(${sql})`
}

/** The definition of a new column. */
export function newColumnSql(column: NewColumn, source: CatalogSource): string {
  const { name, nullable, defaultValue, identity, expression } = column
  const { dialect, isMariaDb } = source
  const type = typed(column.type, `the type of ${name}`, dialect)
  const words = [dialect.quoteIdentifier(name), type]
  if (expression !== null) {
    const sql = typed(expression, `the expression of ${name}`, dialect)
    words.push(`GENERATED ALWAYS AS (${sql}) STORED`)
    if (!nullable && isMariaDb) {
      throw new RefusedError(`${noComputedNotNull} Let ${name} be NULL.`)
    }
  }
  if (!nullable || identity !== null) {
    words.push("NOT NULL")
  } else if (expression === null) {
    // Without it, an older server makes a timestamp `NOT NULL`, and changes it with each row.
    words.push("NULL")
  }
  if (identity !== null) {
    words.push("AUTO_INCREMENT")
  }
  if (defaultValue !== null) {
    const sql = typed(defaultValue, `the default of ${name}`, dialect)
    words.push(`DEFAULT ${defaultSql(sql, type, source)}`)
  }
  return words.join(" ")
}

/** What MariaDB does not have for a new column. */
export const noComputedNotNull = "A computed column of MariaDB cannot be NOT NULL."

/** The part of an `ALTER TABLE` that gives a column another definition. */
export interface ColumnChange {
  readonly sql: string
  /** A query of one value, which is another one when somebody changed the column. */
  readonly unchanged: { readonly sql: string; readonly text: string }
}

/** A column in the statement of its table. */
interface Found {
  readonly statement: TableStatement
  readonly column: ColumnPart
}

/** What reads the definition of the columns of a table, and writes it again. */
export class ColumnWriter {
  private readonly relation: RelationRef
  private readonly source: CatalogSource
  private readonly readsChecks: boolean
  private readonly ask: Ask

  constructor(relation: RelationRef, source: CatalogSource, server: ServerInfo, ask: Ask) {
    const { isMariaDb } = source
    this.relation = relation
    this.source = source
    this.readsChecks = isMariaDb && keepsChecks(server, isMariaDb)
    this.ask = ask
  }

  /** The change of a column that a form asks for. */
  async change(name: string, to: ColumnEdits): Promise<ColumnChange> {
    const { dialect, isMariaDb } = this.source
    const unchanged = await this.expected(name)
    let found = await this.find(name)
    const type = to.type === null ? null : typed(to.type, `the type of ${name}`, dialect)
    let dropsTextOptions = false
    if (type !== null) {
      const plain = isMariaDb ? withoutJson(found, dialect) : null
      // What JSON brings in MariaDB is not a choice of the user.
      dropsTextOptions = plain !== null || !keepsTextOptions(type, dialect)
      found = plain ?? found
    }
    const { statement, column } = found
    const definition = columnWith(statement, column, {
      name: to.name === null ? null : dialect.quoteIdentifier(to.name),
      type,
      nullable: to.nullable,
      default: this.defaultOf(name, to, type, found),
      dropsTextOptions,
    })
    return {
      sql:
        to.name === null
          ? `MODIFY COLUMN ${definition}`
          : `CHANGE COLUMN ${dialect.quoteIdentifier(name)} ${renamed(definition, name, to.name, dialect)}`,
      unchanged,
    }
  }

  /** Removes the check that is written in a column of MariaDB. Null when the column has none. */
  async withoutCheck(name: string): Promise<ColumnChange | null> {
    const unchanged = await this.expected(name)
    const { dialect } = this.source
    const found = withoutOwnCheck(await this.find(name), /^/, dialect)
    if (found === null) {
      return null
    }
    const { statement, column } = found
    return { sql: `MODIFY COLUMN ${statement.sql.slice(column.start, column.end)}`, unchanged }
  }

  /** Whether a check of the table, and not of one of its columns, has a name. */
  async hasTableCheck(name: string): Promise<boolean> {
    const { constraints } = await this.statement()
    return constraints.some(
      (one) => one.kind === "check" && one.column === null && one.name === name,
    )
  }

  private async statement(): Promise<TableStatement> {
    const { dialect } = this.source
    const name = dialect.relationName(this.relation)
    const [row] = await this.ask(`SHOW CREATE TABLE ${name}`)
    const statement = readTableStatement(row?.[1] ?? "", dialect)
    if (statement === null) {
      throw new RefusedError(
        `The definition of ${name} cannot be read. Write the statement in the SQL panel.`,
      )
    }
    return statement
  }

  private async find(name: string): Promise<Found> {
    const found = columnIn(await this.statement(), name)
    if (found === null) {
      throw this.missing(name)
    }
    return found
  }

  private missing(name: string): RefusedError {
    const table = this.source.dialect.relationName(this.relation)
    return new RefusedError(`${table} has no column ${name}. Read its structure again.`)
  }

  /**
   * What the catalog says of a column. `SHOW CREATE TABLE` says more, but also the next number of
   * `AUTO_INCREMENT`, which moves with each new row.
   */
  private async expected(name: string): Promise<ColumnChange["unchanged"]> {
    const column = quoteLiteral(name)
    const facts = [
      ...["column_type", "collation_name", "is_nullable", "column_default", "extra"],
      ...["column_comment", "generation_expression"],
    ]
    if (this.readsChecks) {
      const { schema, name: table } = this.relation
      // The check of a column has its name.
      facts.push(`(SELECT MAX(check_clause) FROM information_schema.check_constraints
    WHERE constraint_schema = ${quoteLiteral(schema)} AND table_name = ${quoteLiteral(table)}
      AND constraint_name = ${column})`)
    }
    const sql = `SELECT JSON_ARRAY(${facts.join(", ")})
FROM information_schema.columns
WHERE ${isTable(this.relation)} AND column_name = ${column}`
    const text = (await this.ask(sql))[0]?.[0] ?? null
    if (text === null) {
      throw this.missing(name)
    }
    return { sql, text }
  }

  /** The default to write, or null to keep the one that the definition has. */
  private defaultOf(
    name: string,
    { defaultValue }: ColumnEdits,
    type: string | null,
    { statement, column }: Found,
  ): { readonly expression: string | null } | null {
    const typeAfter = type ?? (column.type === null ? "" : textAt(statement, column.type))
    if (defaultValue !== null) {
      const { sql } = defaultValue
      if (sql === null) {
        return { expression: null }
      }
      const text = typed(sql, `the default of ${name}`, this.source.dialect)
      return { expression: defaultSql(text, typeAfter, this.source) }
    }
    if (type === null || column.defaultValue === null) {
      return null
    }
    // The new type may only take it as an expression.
    const text = textAt(statement, column.defaultValue)
    return { expression: defaultSql(text, typeAfter, this.source) }
  }
}

function textAt({ sql }: TableStatement, { start, end }: Place): string {
  return sql.slice(start, end)
}

function columnIn(statement: TableStatement, name: string): Found | null {
  const column = statement.columns.find((one) => one.name === name)
  return column === undefined ? null : { statement, column }
}

/** The column without the check that is written in it, or null when it has none that matches. */
function withoutOwnCheck(
  { statement, column }: Found,
  pattern: RegExp,
  dialect: Dialect,
): Found | null {
  const check = statement.constraints.find(
    (one) => one.kind === "check" && one.column === column.name,
  )
  if (check === undefined || !pattern.test(statement.sql.slice(check.start, check.end))) {
    return null
  }
  const without = readTableStatement(removeConstraint(statement, check), dialect)
  return without === null ? null : columnIn(without, column.name)
}

/** JSON is a `longtext` with a check for MariaDB. Gives it without that check, or null for another. */
function withoutJson(found: Found, dialect: Dialect): Found | null {
  return withoutOwnCheck(found, /^check\s*\(\s*json_valid\s*\(/i, dialect)
}

/** Whether a new type has a character set and a collation, and does not give them itself. */
function keepsTextOptions(type: string, dialect: Dialect): boolean {
  const number = typeNumberOf(type)
  const kind = number === null ? null : classOf(number)
  const words = tokenize(type, dialect)
    .filter((token) => token.kind !== "string")
    .map(({ text }) => text)
    .join("")
  return (
    (kind === "text" || kind === "enum" || kind === "set") &&
    !/\b(?:collate|charset|character\s+set)\b/i.test(words)
  )
}

/** Writes the new name of a column where its own check has the old one, as MariaDB keeps it. */
function renamed(definition: string, from: string, to: string, dialect: Dialect): string {
  return tokenize(definition, dialect)
    .map(({ kind, text }) =>
      kind === "quoted-identifier" && unquote(text, dialect) === from
        ? dialect.quoteIdentifier(to)
        : text,
    )
    .join("")
}

/** What a change of type does to the values without an error. */
export interface Conversion {
  readonly losses: readonly string[]
  readonly warnings: readonly string[]
}

const isApproximate = (kind: TypeClass) => kind === "float" || kind === "double"
const isNumber = (kind: TypeClass) =>
  kind === "integer" || kind === "decimal" || isApproximate(kind)

/** The name of a type without its size, such as `datetime`. */
const wordOf = (type: string) => /^[a-z]+/.exec(type.trim().toLowerCase())?.[0] ?? ""

/** The number in `datetime(3)`, or 0 without one. */
const sizeOf = (type: string) => Number(/\(\s*(\d+)/.exec(type)?.[1] ?? 0)

/** How many decimals a `decimal` keeps. */
const scaleOf = (type: string) => Number(/,\s*(\d+)\s*\)/.exec(type)?.[1] ?? 0)

/** Says what the values of a column lose, or may lose, in another type. */
export function conversionOf(column: Column, type: string, isMariaDb: boolean): Conversion {
  const losses: string[] = []
  const warnings: string[] = []
  const from = classOf(column.typeOid)
  const to = classOf(typeNumberOf(type) ?? 0)
  if (isNumber(to)) {
    if (from === "enum" || from === "set") {
      losses.push(`The labels of ${column.name} are replaced by their numbers.`)
    } else if (canRound(from, to, column.typeName, type, isMariaDb)) {
      warnings.push("Numbers can be rounded.")
    }
  }
  if (from === "date" && to === "date") {
    const [before, after] = [wordOf(column.typeName), wordOf(type)]
    const hadDay = before !== "time"
    const hadTime = before !== "date"
    if (after === "date" && hadDay && hadTime) {
      losses.push(`The time of day is removed from ${column.name}.`)
    } else if (after === "time" && hadDay) {
      losses.push(`The day is removed from ${column.name}.`)
    }
    if (after !== "date" && hadTime && sizeOf(type) < sizeOf(column.typeName)) {
      warnings.push("Fractions of a second can be rounded or cut.")
    }
    if ((before === "timestamp") !== (after === "timestamp")) {
      warnings.push("Times are converted with the time zone of this session.")
    }
  }
  return { losses, warnings }
}

/** Whether a number can have more digits than its new type keeps. */
function canRound(
  from: TypeClass,
  to: TypeClass,
  oldType: string,
  newType: string,
  isMariaDb: boolean,
): boolean {
  switch (from) {
    case "integer":
      return to === "float" || (to === "double" && wordOf(oldType) === "bigint")
    case "decimal":
      return isApproximate(to) || scaleOf(newType) < scaleOf(oldType)
    case "double":
      return to !== "double"
    case "float":
      return !isApproximate(to)
    case "text":
      // MariaDB refuses a text that is not a number of the new type.
      return !isMariaDb
    default:
      return false
  }
}
