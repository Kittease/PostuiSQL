// The names that we choose for the indexes and the constraints that have none, in the way of PostgreSQL.
// They are chosen before the SQL is shown, so that the user reads the name that the server will have.
import type { RelationRef } from "../../core/catalog.ts"
import { RefusedError } from "../../core/errors.ts"
import type { Row, Value } from "../../core/result.ts"
import type { NewConstraint, NewIndex, NewIndexKey } from "../../core/structure.ts"
import { unquote } from "../../sql/completion-scope.ts"
import { readTokens } from "../../sql/tokenizer.ts"
import { postgresqlDialect } from "./dialect.ts"

/** Asks the server, and gives its rows. */
export type Ask = (sql: string, params: readonly Value[]) => Promise<readonly Row[]>

/** The name of an index or of a constraint to create. */
export interface WantedName {
  /** What the user typed, or null to choose one. */
  readonly given: string | null
  /** What the chosen name starts with, such as `orders_status`. */
  readonly stem: string
  /** What it ends with, such as `idx`. */
  readonly label: string
}

/** The server cuts a longer name, in bytes, without an error. */
const longestName = 63

/** How many numbers are tried after a name that is taken. */
const attempts = 100

/** An index and a constraint can be in the way of each other: a unique constraint has an index. */
const takenSql = `
WITH wanted AS (
  SELECT w.name FROM pg_catalog.json_array_elements_text($2::pg_catalog.json) AS w (name)
)
SELECT c.relname
FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relname IN (SELECT name FROM wanted)
UNION
SELECT k.conname
FROM pg_catalog.pg_constraint AS k JOIN pg_catalog.pg_namespace AS n ON n.oid = k.connamespace
WHERE n.nspname = $1 AND k.conname IN (SELECT name FROM wanted)`

/** Refuses a name that the server would cut, and gives it back. */
export function checkedName(name: string): string {
  if (Buffer.byteLength(name) > longestName) {
    throw new RefusedError(
      `PostgreSQL cuts a name after ${longestName} bytes. Write a shorter one than ${name}.`,
    )
  }
  return name
}

/**
 * Gives the name of each index and constraint, in their order. A chosen one that is taken in the
 * schema, or by another of them, gets a number.
 */
export async function chooseNames(
  ask: Ask,
  { schema, name: table }: RelationRef,
  wanted: readonly WantedName[],
): Promise<readonly string[]> {
  const taken = new Set([table])
  const candidates: string[] = []
  for (const { given, stem, label } of wanted) {
    if (given !== null) {
      taken.add(checkedName(given))
      continue
    }
    for (let number = 0; number < attempts; number++) {
      candidates.push(numbered(stem, label, number))
    }
  }
  if (candidates.length > 0) {
    for (const [name] of await ask(takenSql, [schema, JSON.stringify(candidates)])) {
      taken.add(name ?? "")
    }
  }
  return wanted.map(({ given, stem, label }) => {
    const name = given ?? freeName(stem, label, taken)
    taken.add(name)
    return name
  })
}

function freeName(stem: string, label: string, taken: ReadonlySet<string>): string {
  for (let number = 0; number < attempts; number++) {
    const name = numbered(stem, label, number)
    if (!taken.has(name)) {
      return name
    }
  }
  throw new RefusedError(
    `${numbered(stem, label, 0)} is taken, and so are the names with a number after it. Type another name.`,
  )
}

/** `orders_status_idx`, then `orders_status_idx1`. The stem is cut when the whole is too long. */
function numbered(stem: string, label: string, number: number): string {
  const end = `_${label}${number === 0 ? "" : number}`
  const characters = Array.from(stem)
  while (Buffer.byteLength(characters.join("")) + end.length > longestName) {
    characters.pop()
  }
  return characters.join("") + end
}

/** The name of a constraint. `columns` are all those of the table. */
export function constraintName(
  table: string,
  constraint: NewConstraint,
  columns: readonly string[],
): WantedName {
  const { name } = constraint
  switch (constraint.kind) {
    case "primary-key":
      return { given: name, stem: table, label: "pkey" }
    case "unique":
      return { given: name, stem: stemOf(table, constraint.columns), label: "key" }
    case "foreign-key":
      return { given: name, stem: stemOf(table, constraint.columns), label: "fkey" }
    case "check": {
      // As the server does: a check on several columns only has the name of the table.
      const named = columnsIn(constraint.condition, columns)
      return { given: name, stem: stemOf(table, named.length === 1 ? named : []), label: "check" }
    }
  }
}

/** The name of an index. */
export function indexName(table: string, { name, keys }: NewIndex): WantedName {
  return { given: name, stem: stemOf(table, keys.map(keyName)), label: "idx" }
}

/** An expression counts as the function that it calls, or as `expr`. */
function keyName({ kind, text }: NewIndexKey): string {
  return kind === "column" ? text : (/^\s*([a-z_][a-z0-9_]*)\s*\(/.exec(text)?.[1] ?? "expr")
}

function stemOf(table: string, parts: readonly string[]): string {
  return [table, ...parts].join("_")
}

/** Those of the columns that a condition names. */
function columnsIn(condition: string, columns: readonly string[]): string[] {
  const words = new Set<string>()
  for (const { kind, text } of readTokens(condition, 0, "(", () => false, postgresqlDialect)) {
    if (kind === "quoted-identifier") {
      words.add(unquote(text, postgresqlDialect))
    } else if (kind === "identifier" || kind === "keyword") {
      words.add(postgresqlDialect.foldIdentifier(text))
    }
  }
  return columns.filter((column) => words.has(column))
}
