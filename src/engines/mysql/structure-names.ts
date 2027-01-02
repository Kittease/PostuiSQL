// The names that we choose for the indexes and the constraints of MySQL and MariaDB that have none. They
// are chosen before the SQL is shown, so that the user reads the name that the server will have.
import type { Dialect, NewConstraint, NewIndex, RelationRef, Row } from "../../core/index.ts"
import { unquote } from "../../sql/completion-scope.ts"
import { readTokens } from "../../sql/tokenizer.ts"
import { quoteLiteral } from "./literal.ts"

/** Asks the server, and gives its rows. */
export type Ask = (sql: string) => Promise<readonly Row[]>

/** The name of an index or of a constraint to create. */
export interface WantedName {
  /** What the user typed, or null to choose one. */
  readonly given: string | null
  /** What the chosen name starts with, such as `orders_status`. */
  readonly stem: string
  /** What it ends with, such as `idx`. */
  readonly label: string
}

/** In characters. The servers refuse a longer name. */
const longestName = 64

/**
 * The condition that finds a table in `information_schema`. MariaDB also gives the tables whose names
 * only differ by their case, unless the bytes are compared.
 */
export function isTable({ schema, name }: RelationRef): string {
  const [inSchema, named] = [quoteLiteral(schema), quoteLiteral(name)]
  return `table_schema = ${inSchema} AND table_name = ${named}
  AND CAST(table_schema AS BINARY) = ${inSchema} AND CAST(table_name AS BINARY) = ${named}`
}

/** A foreign key has a name of its own in its schema, and so has a check of MySQL. */
function takenSql(relation: RelationRef): string {
  return `
SELECT constraint_name FROM information_schema.table_constraints
WHERE constraint_schema = ${quoteLiteral(relation.schema)}
UNION
SELECT index_name FROM information_schema.statistics
WHERE ${isTable(relation)}`
}

/**
 * Gives the name of each index and constraint, in their order. A chosen one that is taken gets a
 * number.
 */
export async function chooseNames(
  ask: Ask,
  relation: RelationRef,
  wanted: readonly WantedName[],
): Promise<readonly string[]> {
  // The servers compare these names whatever their case.
  const taken = new Set<string>()
  for (const { given } of wanted) {
    if (given !== null) {
      taken.add(given.toLowerCase())
    }
  }
  if (taken.size < wanted.length) {
    for (const [name] of await ask(takenSql(relation))) {
      taken.add((name ?? "").toLowerCase())
    }
  }
  return wanted.map(({ given, stem, label }) => {
    if (given !== null) {
      return given
    }
    let number = 0
    let name = numbered(stem, label, number)
    while (taken.has(name.toLowerCase())) {
      number++
      name = numbered(stem, label, number)
    }
    taken.add(name.toLowerCase())
    return name
  })
}

/** `orders_status_idx`, then `orders_status_idx1`. The stem is cut when the whole is too long. */
function numbered(stem: string, label: string, number: number): string {
  const end = `_${label}${number === 0 ? "" : number}`
  return stem.slice(0, longestName - end.length) + end
}

/**
 * The name of a constraint. That of a primary key is not used: the servers call them all `PRIMARY`.
 *
 * @param columns all those of the table.
 */
export function constraintName(
  table: string,
  constraint: NewConstraint,
  columns: readonly string[],
  dialect: Dialect,
): WantedName {
  const { name } = constraint
  switch (constraint.kind) {
    case "primary-key":
      return { given: "PRIMARY", stem: table, label: "pkey" }
    case "unique":
      return { given: name, stem: stemOf(table, constraint.columns), label: "key" }
    case "foreign-key":
      return { given: name, stem: stemOf(table, constraint.columns), label: "fkey" }
    case "check": {
      const named = columnsIn(constraint.condition, columns, dialect)
      return { given: name, stem: stemOf(table, named.length === 1 ? named : []), label: "check" }
    }
  }
}

/** The name of an index. An expression counts as the function that it calls, or as `expr`. */
export function indexName(table: string, { name, keys }: NewIndex): WantedName {
  const parts = keys.map(({ kind, text }) =>
    kind === "column" ? text : (/^\s*(\w+)\s*\(/.exec(text)?.[1]?.toLowerCase() ?? "expr"),
  )
  return { given: name, stem: stemOf(table, parts), label: "idx" }
}

function stemOf(table: string, parts: readonly string[]): string {
  return [table, ...parts].join("_")
}

/** Those of the columns that a condition names. */
export function columnsIn(
  condition: string,
  columns: readonly string[],
  dialect: Dialect,
): readonly string[] {
  const words = new Set<string>()
  for (const { kind, text } of readTokens(condition, 0, "(", () => false, dialect)) {
    if (kind === "quoted-identifier" || kind === "identifier" || kind === "keyword") {
      words.add(unquote(text, dialect).toLowerCase())
    }
  }
  return columns.filter((column) => words.has(column.toLowerCase()))
}
