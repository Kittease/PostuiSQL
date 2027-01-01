// What is read of one relation when it is looked at: its indexes, its checks, its triggers, and the SQL
// that creates it, which the server writes.
import type {
  CheckConstraint,
  Index,
  RelationDetail,
  RelationRef,
  Trigger,
} from "../../core/catalog.ts"
import type { Connection } from "../../core/connection.ts"
import type { ResultSet, Value } from "../../core/result.ts"
import { tokenize } from "../../sql/tokenizer.ts"
import {
  compareTexts,
  jsonColumnIn,
  keepsChecks,
  type NamedRow,
  namedRows,
} from "./catalog-snapshot.ts"
import { type CatalogSource, checkOf, expressionOf } from "./catalog-texts.ts"
import { MysqlError } from "./errors.ts"
import { quoteLiteral } from "./literal.ts"

/** The conditions that find a relation, for two columns of `information_schema`. */
function isRelation({ schema, name }: RelationRef, schemaColumn: string, nameColumn: string) {
  return `${schemaColumn} = ${quoteLiteral(schema)} AND ${nameColumn} = ${quoteLiteral(name)}`
}

function relationSql(relation: RelationRef): string {
  return `
SELECT table_name FROM information_schema.tables
WHERE ${isRelation(relation, "table_schema", "table_name")}`
}

/** The expressions, and the indexes that are not used, are in columns that only some versions have. */
function indexesSql(relation: RelationRef): string {
  return `
SELECT * FROM information_schema.statistics
WHERE ${isRelation(relation, "table_schema", "table_name")}
ORDER BY index_name, seq_in_index`
}

function checksSql(relation: RelationRef, isMariaDb: boolean): string {
  return isMariaDb
    ? `
SELECT * FROM information_schema.check_constraints
WHERE ${isRelation(relation, "constraint_schema", "table_name")}`
    : `
SELECT t.table_name, t.enforced, c.constraint_name, c.check_clause
FROM information_schema.table_constraints AS t JOIN information_schema.check_constraints AS c
  ON c.constraint_schema = t.constraint_schema AND c.constraint_name = t.constraint_name
WHERE t.constraint_type = 'CHECK' AND ${isRelation(relation, "t.table_schema", "t.table_name")}`
}

/** The columns that can be a `JSON` of MariaDB, which is this type with a check. */
function longTextsSql(relation: RelationRef): string {
  return `
SELECT table_name, column_name FROM information_schema.columns
WHERE column_type = 'longtext' AND ${isRelation(relation, "table_schema", "table_name")}`
}

/** In the order that they run. */
function triggersSql(relation: RelationRef): string {
  return `
SELECT event_object_table AS table_name, trigger_name, action_timing, event_manipulation
FROM information_schema.triggers
WHERE ${isRelation(relation, "event_object_schema", "event_object_table")}
ORDER BY action_timing, event_manipulation, action_order`
}

/** The rows about a relation: MariaDB also gives those of the names that only differ by their case. */
function rowsAbout({ name }: RelationRef, result: ResultSet | undefined): readonly NamedRow[] {
  return namedRows(result).filter((row) => row.get("table_name") === name)
}

/** Reads the indexes, checks and triggers of a relation. Rejects when it does not exist. */
export async function readDetail(
  connection: Connection,
  relation: RelationRef,
  source: CatalogSource,
): Promise<RelationDetail> {
  const { isMariaDb } = source
  const hasChecks = keepsChecks(connection.server, isMariaDb)
  const statements = [
    relationSql(relation),
    indexesSql(relation),
    triggersSql(relation),
    ...(hasChecks ? [checksSql(relation, isMariaDb)] : []),
    ...(isMariaDb ? [longTextsSql(relation)] : []),
  ]
  const results = await connection.query(statements.join(";\n"))
  if (rowsAbout(relation, results[0]).length === 0) {
    throw missingRelation(relation)
  }
  const triggers = await readTriggers(connection, relation, rowsAbout(relation, results[2]), source)
  const longTexts = new Set(
    (isMariaDb ? rowsAbout(relation, results.at(-1)) : []).map((row) => row.get("column_name")),
  )
  return {
    indexes: toIndexes(relation, rowsAbout(relation, results[1]), source),
    checks: (hasChecks ? rowsAbout(relation, results[3]) : [])
      // That of a `JSON` column of MariaDB is a part of its type.
      .filter((row) => !longTexts.has(jsonColumnIn(row)))
      .map((row) => toCheck(row, source))
      .toSorted((a, b) => compareTexts(a.name, b.name)),
    triggers: triggers
      .map((trigger): Trigger => toTrigger(trigger, source))
      .toSorted((a, b) => compareTexts(a.name, b.name)),
  }
}

/** The error of a relation that does not exist, as the servers say it. */
function missingRelation({ schema, name }: RelationRef): MysqlError {
  return new MysqlError(1146, "42S02", `Table '${schema}.${name}' doesn't exist`)
}

/** The primary key first, then by name. */
function toIndexes(
  relation: RelationRef,
  rows: readonly NamedRow[],
  source: CatalogSource,
): readonly Index[] {
  return [...Map.groupBy(rows, (row) => row.get("index_name") ?? "")]
    .map(([name, parts]) => toIndex(relation, name, parts, source))
    .toSorted((a, b) => Number(b.primary) - Number(a.primary) || compareTexts(a.name, b.name))
}

/** What comes before `INDEX` for the methods that are not one of an ordinary index. */
const specialMethods: ReadonlySet<string> = new Set(["FULLTEXT", "SPATIAL", "VECTOR"])

/** @param rows those of `indexesSql` for one index: a row for each of its columns. */
function toIndex(
  relation: RelationRef,
  name: string,
  rows: readonly NamedRow[],
  source: CatalogSource,
): Index {
  const { dialect } = source
  const first = rows[0]
  const primary = name === "PRIMARY"
  const unique = first?.get("non_unique") === "0"
  const method = (first?.get("index_type") ?? "").toUpperCase()
  const isSpecial = specialMethods.has(method)
  const keys = rows.map((row) => {
    const column = row.get("column_name") ?? null
    const expression = row.get("expression") ?? ""
    const size = row.get("sub_part") ?? null
    return [
      column === null ? `(${expressionOf(expression, source)})` : dialect.quoteIdentifier(column),
      // How many characters are indexed. For a place, it is only how the server stores it.
      ...(size === null || isSpecial ? [] : [`(${size})`]),
      ...(row.get("collation") === "D" ? [" DESC"] : []),
    ].join("")
  })
  const isHidden = first?.get("is_visible") === "NO"
  const isIgnored = first?.get("ignored") === "YES"
  const kind = isSpecial ? `${method} ` : unique ? "UNIQUE " : ""
  const definition = [
    `CREATE ${kind}INDEX ${dialect.quoteIdentifier(name)}`,
    `ON ${dialect.relationName(relation)} (${keys.join(", ")})`,
    ...(method === "HASH" ? ["USING HASH"] : []),
    ...(isHidden ? ["INVISIBLE"] : isIgnored ? ["IGNORED"] : []),
  ].join(" ")
  return {
    name,
    unique,
    primary,
    method: method.toLowerCase(),
    keys,
    definition: primary ? `PRIMARY KEY (${keys.join(", ")})` : definition,
  }
}

function toCheck(row: NamedRow, source: CatalogSource): CheckConstraint {
  const end = row.get("enforced") === "NO" ? " NOT ENFORCED" : ""
  return {
    name: row.get("constraint_name") ?? "",
    definition: `${checkOf(row.get("check_clause") ?? "", source)}${end}`,
  }
}

/** A trigger with the statement that the server gives for it. */
interface StoredTrigger {
  readonly name: string
  readonly timing: string
  readonly event: string
  /** With the account that it runs as, and the names as they were written. */
  readonly statement: string
}

/**
 * Asks for the statement of each trigger. The one of `information_schema` loses the backslashes of its
 * strings, so it would not do the same.
 *
 * @param rows those of `triggersSql`.
 */
async function readTriggers(
  connection: Connection,
  { schema }: RelationRef,
  rows: readonly NamedRow[],
  { dialect }: CatalogSource,
): Promise<readonly StoredTrigger[]> {
  if (rows.length === 0) {
    return []
  }
  const nameOf = (row: NamedRow) => row.get("trigger_name") ?? ""
  const statements = rows.map(
    (row) => `SHOW CREATE TRIGGER ${dialect.relationName({ schema, name: nameOf(row) })}`,
  )
  const results = await connection.query(statements.join(";\n"))
  return rows.map(
    (row, index): StoredTrigger => ({
      name: nameOf(row),
      timing: row.get("action_timing") ?? "",
      event: row.get("event_manipulation") ?? "",
      statement: textAt(results[index], 2),
    }),
  )
}

/** The text of one column of a statement that gives one row. */
function textAt(result: ResultSet | undefined, column: number): string {
  const value: Value | undefined = result?.rows[0]?.[column]
  return value ?? ""
}

/** Writes what comes before the moment of the trigger again: MariaDB keeps it as it was typed. */
function toTrigger(
  { name, timing, event, statement }: StoredTrigger,
  { dialect }: CatalogSource,
): Trigger {
  const words = tokenize(statement, dialect).filter(({ kind }) => kind !== "whitespace")
  const isWord = (index: number, word: string) =>
    words[index]?.text.toUpperCase() === word.toUpperCase()
  const start = words.find((_, index) => isWord(index, timing) && isWord(index + 1, event))?.start
  return {
    name,
    enabled: true,
    definition:
      start === undefined
        ? statement
        : `CREATE TRIGGER ${dialect.quoteIdentifier(name)} ${statement.slice(start)}`,
  }
}

/**
 * Asks the server for the SQL that creates a relation, its indexes included, and for that of its
 * triggers. Rejects when the relation does not exist. The names of its own schema are not written.
 */
export async function readDdl(
  connection: Connection,
  relation: RelationRef,
  source: CatalogSource,
): Promise<string> {
  // The server gives the statement of a view in the same place.
  const [created, listed] = await connection.query(
    `SHOW CREATE TABLE ${source.dialect.relationName(relation)};\n${triggersSql(relation)}`,
  )
  const triggers = await readTriggers(connection, relation, rowsAbout(relation, listed), source)
  const texts = [
    `${textAt(created, 1)};`,
    ...triggers.map(({ statement }) => terminated(statement, source)),
  ]
  return `${texts.join("\n\n")}\n`
}

/**
 * Ends a trigger. When its body has semicolons, they must not end it: `DELIMITER` says so to our editor
 * and to the programs of both servers.
 */
function terminated(statement: string, { dialect }: CatalogSource): string {
  const tokens = tokenize(statement, dialect)
  // What ends the statement must not be in the comment of its last line.
  const body = tokens.at(-1)?.kind === "line-comment" ? `${statement}\n` : statement
  if (!tokens.some(({ text }) => text === ";")) {
    return `${body};`
  }
  const end = ["$$", "//", ";;"].find((mark) => !statement.includes(mark)) ?? "$postuisql$"
  return `DELIMITER ${end}\n${body}${end}\nDELIMITER ;`
}
