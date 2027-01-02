// How SQLite writes a new table, a new column and a new index, and the names that we choose for the
// indexes and the constraints that have none. What the user typed is checked here.
import {
  type ForeignKeyAction,
  type NewColumn,
  type NewConstraint,
  type NewIndex,
  type NewIndexKey,
  RefusedError,
  type RelationRef,
} from "../../core/index.ts"
import { fragmentProblem } from "../../sql/fragment.ts"
import { closeOf, meaningful, namesIn } from "./definition.ts"
import { sqliteDialect } from "./dialect.ts"
import { quoteIdentifier } from "./keywords.ts"
import { folded } from "./numbers.ts"

const { relationName } = sqliteDialect

/** The name of an index or of a constraint to create. */
interface WantedName {
  /** What the user typed, or null to choose one. */
  readonly given: string | null
  /** What the chosen name starts with, such as `orders_status`. */
  readonly stem: string
  /** What it ends with, such as `idx`. */
  readonly label: string
}

/** Writes a new name. SQLite takes an empty one, which nothing could then show. */
export function newName(name: string): string {
  if (name.trim() === "") {
    throw new RefusedError("A name is empty. Write at least one letter.")
  }
  return quoteIdentifier(name)
}

/** SQL that the user typed, which must not reach past its place. `what` names it in the refusal. */
function typed(sql: string, what: string): string {
  const problem = fragmentProblem(sql, sqliteDialect)
  if (problem !== null) {
    throw new RefusedError(`Check ${what}. ${problem}`)
  }
  return sql.trim()
}

/** A list of columns between parentheses. */
function listOf(columns: readonly string[]): string {
  return `(${columns.map(quoteIdentifier).join(", ")})`
}

/**
 * Writes what follows `DEFAULT`: SQLite takes a single value there, and anything else between
 * parentheses, which the catalog leaves out.
 */
function defaultSql(sql: string, column: string): string {
  const text = typed(sql, `the default of ${column}`)
  const tokens = meaningful(text)
  const first = tokens[0]?.text
  const isValue = tokens.length === (first === "-" || first === "+" ? 2 : 1)
  const isClosed = first === "(" && closeOf(tokens, 0) === tokens.length - 1
  return isValue || isClosed ? text : `(${text})`
}

/**
 * Writes the definition of a new column.
 *
 * @param key what makes it the number of the row, or null for any other column.
 */
export function columnSql(column: NewColumn, key: string | null): string {
  const { name, type, nullable, defaultValue, expression } = column
  const words = [newName(name)]
  // A column of SQLite can have no type.
  if (type.trim() !== "") {
    words.push(typed(type, `the type of ${name}`))
  }
  if (expression !== null) {
    words.push(`GENERATED ALWAYS AS (${typed(expression, `the expression of ${name}`)}) VIRTUAL`)
  }
  if (key !== null) {
    // It is never NULL.
    words.push(key)
  } else if (!nullable) {
    words.push("NOT NULL")
  }
  if (defaultValue !== null) {
    words.push(`DEFAULT ${defaultSql(defaultValue, name)}`)
  }
  return words.join(" ")
}

const actionWords: Readonly<Record<ForeignKeyAction, string>> = {
  "no-action": "NO ACTION",
  restrict: "RESTRICT",
  cascade: "CASCADE",
  "set-null": "SET NULL",
  "set-default": "SET DEFAULT",
}

function constraintSql(name: string, constraint: NewConstraint, schema: string): string {
  const start = `CONSTRAINT ${newName(name)}`
  switch (constraint.kind) {
    case "primary-key":
      return `${start} PRIMARY KEY ${listOf(constraint.columns)}`
    case "unique":
      return `${start} UNIQUE ${listOf(constraint.columns)}`
    case "check":
      return `${start} CHECK (${typed(constraint.condition, "the condition of the check")})`
    case "foreign-key": {
      const { columns, to, referencedColumns, onUpdate, onDelete } = constraint
      if (folded(to.schema) !== folded(schema)) {
        throw new RefusedError(
          `A foreign key of SQLite only points to a table of the same file, and ${relationName(to)} is in another one.`,
        )
      }
      const actions =
        (onUpdate === "no-action" ? "" : ` ON UPDATE ${actionWords[onUpdate]}`) +
        (onDelete === "no-action" ? "" : ` ON DELETE ${actionWords[onDelete]}`)
      // SQLite takes no schema here.
      return `${start} FOREIGN KEY ${listOf(columns)} REFERENCES ${quoteIdentifier(to.name)} ${listOf(referencedColumns)}${actions}`
    }
  }
}

/** Writes the `CREATE TABLE` of a new table. */
export function tableSql(
  relation: RelationRef,
  columns: readonly NewColumn[],
  constraints: readonly NewConstraint[],
): string {
  const { schema, name } = relation
  newName(name)
  const numbered = columns.findIndex(({ identity }) => identity !== null)
  const primary = constraints.findIndex(({ kind }) => kind === "primary-key")
  const wanted = constraints.map((constraint) => constraintName(name, constraint, columns))
  if (numbered >= 0) {
    checkNumbered(columns, constraints)
    if (primary < 0) {
      wanted.push({ given: null, stem: name, label: "pkey" })
    }
  }
  const names = chooseNames(wanted, [])
  const keyName = names[primary < 0 ? constraints.length : primary] ?? ""
  const parts = columns.map((column, place) =>
    columnSql(column, place === numbered ? `CONSTRAINT ${newName(keyName)} PRIMARY KEY` : null),
  )
  constraints.forEach((constraint, place) => {
    if (numbered < 0 || place !== primary) {
      parts.push(constraintSql(names[place] ?? "", constraint, schema))
    }
  })
  return `CREATE TABLE ${relationName(relation)} (\n  ${parts.join(",\n  ")}\n)`
}

/** Refuses a numbered column that SQLite would not number: it says nothing of it by itself. */
function checkNumbered(columns: readonly NewColumn[], constraints: readonly NewConstraint[]): void {
  const [column, another] = columns.filter(({ identity }) => identity !== null)
  if (column === undefined) {
    return
  }
  const keys = constraints.flatMap((one) => (one.kind === "primary-key" ? [one.columns] : []))
  const isKey = keys.every((key) => key.length === 1 && key[0] === column.name)
  if (another !== undefined || !isKey || folded(column.type.trim()) !== "integer") {
    throw new RefusedError(
      `SQLite only numbers a column of the type INTEGER that is the whole primary key of its table. Change ${column.name} or the primary key.`,
    )
  }
  if (column.identity === "always") {
    throw new RefusedError(
      `SQLite numbers ${column.name} only when a row gives no number. It cannot refuse one that is given.`,
    )
  }
}

/** Writes the `CREATE INDEX` of an index, whose name was chosen. */
export function indexSql(
  { schema, name: table }: RelationRef,
  name: string,
  index: NewIndex,
): string {
  const { unique, keys, condition } = index
  const where =
    condition === null ? "" : `\n  WHERE ${typed(condition, "the condition of the index")}`
  // The schema is on the index: SQLite takes none on the table.
  return `CREATE ${unique ? "UNIQUE " : ""}INDEX ${quoteIdentifier(schema)}.${newName(name)}
  ON ${quoteIdentifier(table)} (${keys.map(keySql).join(", ")})${where}`
}

function keySql({ kind, text, descending }: NewIndexKey): string {
  const key =
    kind === "column" ? quoteIdentifier(text) : `(${typed(text, "the expression of the index")})`
  return descending ? `${key} DESC` : key
}

/**
 * Gives the name of an index: the one that was typed, or one that we choose.
 *
 * @param taken the names of the tables, the views and the indexes that are there.
 */
export function indexName(
  table: string,
  { name, keys }: NewIndex,
  taken: readonly string[],
): string {
  const wanted = { given: name, stem: stemOf(table, keys.map(keyName)), label: "idx" }
  return chooseNames([wanted], taken)[0] ?? ""
}

/** An expression counts as the function that it calls, or as `expr`. */
function keyName({ kind, text }: NewIndexKey): string {
  return kind === "column" ? text : (/^\s*([a-z_]\w*)\s*\(/i.exec(text)?.[1] ?? "expr")
}

function constraintName(
  table: string,
  constraint: NewConstraint,
  columns: readonly NewColumn[],
): WantedName {
  const { name: given } = constraint
  switch (constraint.kind) {
    case "primary-key":
      return { given, stem: table, label: "pkey" }
    case "unique":
      return { given, stem: stemOf(table, constraint.columns), label: "key" }
    case "foreign-key":
      return { given, stem: stemOf(table, constraint.columns), label: "fkey" }
    case "check": {
      // As PostgreSQL does: a check on several columns only has the name of the table.
      const names = namesIn(constraint.condition)
      const used = columns.map(({ name }) => name).filter((name) => names.has(folded(name)))
      return { given, stem: stemOf(table, used.length === 1 ? used : []), label: "check" }
    }
  }
}

function stemOf(table: string, parts: readonly string[]): string {
  return [table, ...parts].join("_")
}

/** Gives each name in the way of PostgreSQL: `orders_status_idx`, then `orders_status_idx1`. */
function chooseNames(wanted: readonly WantedName[], others: readonly string[]): readonly string[] {
  const taken = new Set(others.map(folded))
  for (const { given } of wanted) {
    if (given !== null) {
      taken.add(folded(given))
    }
  }
  return wanted.map(({ given, stem, label }) => {
    let name = given ?? `${stem}_${label}`
    for (let number = 1; given === null && taken.has(folded(name)); number++) {
      name = `${stem}_${label}${number}`
    }
    taken.add(folded(name))
    return name
  })
}
