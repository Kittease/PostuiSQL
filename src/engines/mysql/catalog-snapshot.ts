// The statements that read `information_schema`, and what their rows mean. A schema is a database here.
//
// The rows are put together here and not by joins: these tables have no index, and MariaDB compares
// the names in them whatever their case, where `orders` and `Orders` are two tables.
import type {
  CatalogSnapshot,
  Column,
  ForeignKey,
  ForeignKeyAction,
  Key,
  Relation,
  Schema,
} from "../../core/catalog.ts"
import type { Connection, ServerInfo } from "../../core/connection.ts"
import type { ResultSet, Row, Value } from "../../core/result.ts"
import {
  type CatalogSource,
  declarationOf,
  defaultOf,
  jsonColumnOf,
  typeNameOf,
} from "./catalog-texts.ts"
import { columnNumber, declareColumn, tableNumber } from "./client/origins.ts"

/** The current database is null when the session has none. */
const schemasSql = "SELECT schema_name, DATABASE() FROM information_schema.schemata"

/**
 * Only MariaDB lists its sequences, and its temporary tables, whose columns it does not give. MySQL
 * tells nothing of its own temporary tables.
 */
const relationsSql = `
SELECT table_schema, table_name, table_type, table_rows, engine FROM information_schema.tables
WHERE table_type NOT IN ('SEQUENCE', 'TEMPORARY')`

/** What can store a table and undo a change there: InnoDB, and the plugins that can too. */
const transactionalSql = "SELECT engine FROM information_schema.engines WHERE transactions = 'YES'"

const columnsSql = `
SELECT table_schema, table_name, column_name, column_type, is_nullable, column_default, extra
FROM information_schema.columns
ORDER BY table_schema, table_name, ordinal_position`

/** Every unique index is a constraint. The column is null for an expression. */
const keysSql = `
SELECT table_schema, table_name, index_name, column_name FROM information_schema.statistics
WHERE non_unique = 0
ORDER BY table_schema, table_name, index_name, seq_in_index`

const foreignKeysSql = `
SELECT table_schema, table_name, constraint_name, column_name,
  referenced_table_schema, referenced_table_name, referenced_column_name
FROM information_schema.key_column_usage
WHERE referenced_table_name IS NOT NULL
ORDER BY table_schema, table_name, constraint_name, ordinal_position`

const actionsSql = `
SELECT constraint_schema, table_name, constraint_name, update_rule, delete_rule
FROM information_schema.referential_constraints`

/** Older versions do not say whether a check is the one of a column. */
const checksSql = "SELECT * FROM information_schema.check_constraints"

/** Whether a server keeps the checks. The older ones read them, and MySQL forgets them. */
export function keepsChecks({ versionNumber }: ServerInfo, isMariaDb: boolean): boolean {
  return isMariaDb
    ? versionNumber >= 100_310 || (versionNumber >= 100_222 && versionNumber < 100_300)
    : versionNumber >= 80_016
}

/** A row by the names of its columns, in lower case: MySQL 8 gives them in capitals. */
export type NamedRow = ReadonlyMap<string, Value>

/** Reads the rows of a statement whose columns depend on the version of the server. */
export function namedRows(result: ResultSet | undefined): readonly NamedRow[] {
  const names = result?.fields.map(({ name }) => name.toLowerCase()) ?? []
  return (result?.rows ?? []).map(
    (row) => new Map(names.map((name, index): [string, Value] => [name, row[index] ?? null])),
  )
}

/** Sorts texts in the same order on every server, whatever its collation. */
export function compareTexts(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Reads the whole snapshot, schemas of the system included. */
export async function readSnapshot(
  connection: Connection,
  source: CatalogSource,
): Promise<CatalogSnapshot> {
  const { dialect, isMariaDb } = source
  const statements = [
    schemasSql,
    relationsSql,
    columnsSql,
    keysSql,
    foreignKeysSql,
    actionsSql,
    transactionalSql,
    // JSON is a type of MySQL, and a text with a check for MariaDB.
    ...(isMariaDb && keepsChecks(connection.server, isMariaDb) ? [checksSql] : []),
  ]
  const results = await connection.query(statements.join(";\n"))
  const rowsOf = (index: number): readonly Row[] => results[index]?.rows ?? []
  const database = rowsOf(0)[0]?.[1] ?? null
  return {
    database: database ?? "",
    schemas: rowsOf(0)
      .map(([name]): Schema => {
        const schema = name ?? ""
        return { name: schema, system: dialect.isSystemSchema(schema) }
      })
      .toSorted((a, b) => Number(a.system) - Number(b.system) || compareTexts(a.name, b.name)),
    relations: toRelations(
      rowsOf(1),
      toColumns(rowsOf(2), jsonColumnsIn(namedRows(results[7])), source),
      toKeys(rowsOf(3)),
      new Set(rowsOf(6).map(([engine]) => (engine ?? "").toLowerCase())),
    ),
    foreignKeys: toForeignKeys(rowsOf(4), rowsOf(5)),
    // The labels of an ENUM are in the type of its column.
    enums: [],
    searchPath: database === null ? [] : [database],
  }
}

/**
 * The column that a check of MariaDB makes a JSON one, or null for any other check. A check of the
 * table, and not of the column, does not change what the column is.
 */
export function jsonColumnIn(check: NamedRow): string | null {
  return check.get("level") === "Table" ? null : jsonColumnOf(check.get("check_clause") ?? "")
}

/** The numbers of the columns of MariaDB that hold JSON, as its results say. */
function jsonColumnsIn(checks: readonly NamedRow[]): ReadonlySet<number> {
  const found = new Set<number>()
  for (const check of checks) {
    const column = jsonColumnIn(check)
    if (column !== null) {
      const schema = check.get("constraint_schema") ?? ""
      found.add(columnNumber(schema, check.get("table_name") ?? "", column))
    }
  }
  return found
}

/** The columns of each table, by its number. */
function toColumns(
  rows: readonly Row[],
  jsonColumns: ReadonlySet<number>,
  source: CatalogSource,
): ReadonlyMap<number, readonly Column[]> {
  const found = new Map<number, Column[]>()
  for (const [schemaText, tableText, nameText, typeText, nullable, value, extraText] of rows) {
    const schema = schemaText ?? ""
    const table = tableText ?? ""
    const name = nameText ?? ""
    const type = typeText ?? ""
    const extra = extraText ?? ""
    const number = columnNumber(schema, table, name)
    const isJson = jsonColumns.has(number)
    const typeOid = declareColumn(schema, table, name, isJson ? "json" : declarationOf(type))
    const generated = /\b(?:VIRTUAL|STORED|PERSISTENT) GENERATED\b/i.test(extra)
    listIn(found, tableNumber(schema, table)).push({
      number,
      name,
      typeOid,
      typeName: isJson && type.toLowerCase() === "longtext" ? "json" : typeNameOf(type),
      nullable: nullable === "YES",
      defaultValue: generated ? null : defaultOf(value ?? null, extra, typeOid, source),
      // A number of ours is always accepted.
      identity: /\bauto_increment\b/i.test(extra) ? "by-default" : null,
      generated,
    })
  }
  return found
}

/** The keys of a table. */
interface TableKeys {
  readonly primary: Key | null
  /** Sorted by name. */
  readonly unique: readonly Key[]
}

/** The keys of each table, by its number. */
function toKeys(rows: readonly Row[]): ReadonlyMap<number, TableKeys> {
  const columnsOf = new Map<number, Map<string, (string | null)[]>>()
  for (const [schema, table, name, column] of rows) {
    const number = tableNumber(schema ?? "", table ?? "")
    const indexes = columnsOf.get(number) ?? new Map<string, (string | null)[]>()
    columnsOf.set(number, indexes)
    listIn(indexes, name ?? "").push(column ?? null)
  }
  const found = new Map<number, TableKeys>()
  for (const [number, indexes] of columnsOf) {
    const keys: Key[] = []
    for (const [name, columns] of indexes) {
      const named = columns.flatMap((column) => (column === null ? [] : [column]))
      // An expression can be unique when the columns beside it are not.
      if (named.length === columns.length) {
        keys.push({ name, columns: named })
      }
    }
    found.set(number, {
      // No other index can have this name.
      primary: keys.find(({ name }) => name === "PRIMARY") ?? null,
      unique: keys
        .filter(({ name }) => name !== "PRIMARY")
        .toSorted((a, b) => compareTexts(a.name, b.name)),
    })
  }
  return found
}

function toRelations(
  rows: readonly Row[],
  columnsOf: ReadonlyMap<number, readonly Column[]>,
  keysOf: ReadonlyMap<number, TableKeys>,
  transactional: ReadonlySet<string>,
): readonly Relation[] {
  return rows
    .map(([schemaText, nameText, type, count, engine]): Relation => {
      const schema = schemaText ?? ""
      const name = nameText ?? ""
      const oid = tableNumber(schema, name)
      const keys = keysOf.get(oid)
      const rowCount = Number(count ?? 0)
      const isView = /\bVIEW$/.test(type ?? "")
      return {
        oid,
        kind: isView ? "view" : "table",
        // InnoDB says 0 until it has counted, even for a table that has rows.
        estimatedRows: isView || rowCount === 0 ? null : rowCount,
        columns: columnsOf.get(oid) ?? [],
        primaryKey: keys?.primary ?? null,
        uniqueKeys: keys?.unique ?? [],
        rowSecurity: { enabled: false, forced: false, policies: [] },
        schema,
        name,
        // A view has none, and neither has a table that the server cannot read.
        withoutRollback:
          engine === null || engine === undefined || transactional.has(engine.toLowerCase())
            ? null
            : engine,
      }
    })
    .toSorted((a, b) => compareTexts(a.schema, b.schema) || compareTexts(a.name, b.name))
}

/**
 * @param rows those of `foreignKeysSql`.
 * @param actions those of `actionsSql`.
 */
function toForeignKeys(rows: readonly Row[], actions: readonly Row[]): readonly ForeignKey[] {
  const rules = new Map(actions.map((row): [string, Row] => [nameOfKey(row), row]))
  return [...Map.groupBy(rows, (row) => nameOfKey(row))]
    .map(([key, parts]): ForeignKey => {
      const [schema, table, name, , toSchema, toTable] = parts[0] ?? []
      const [, , , onUpdate, onDelete] = rules.get(key) ?? []
      return {
        name: name ?? "",
        from: { schema: schema ?? "", name: table ?? "" },
        columns: parts.map(([, , , column]) => column ?? ""),
        to: { schema: toSchema ?? "", name: toTable ?? "" },
        referencedColumns: parts.map((part) => part[6] ?? ""),
        onUpdate: actionOf(onUpdate),
        onDelete: actionOf(onDelete),
      }
    })
    .toSorted(
      (a, b) =>
        compareTexts(a.from.schema, b.from.schema) ||
        compareTexts(a.from.name, b.from.name) ||
        compareTexts(a.name, b.name),
    )
}

/** What tells a foreign key from the others: its schema, its table and its name come first. */
function nameOfKey(row: Row): string {
  return JSON.stringify([row[0] ?? "", row[1] ?? "", row[2] ?? ""])
}

/**
 * `RESTRICT` and `NO ACTION` are the same for these servers, which check a key at once. When a key
 * says nothing, MySQL gives one and MariaDB the other.
 */
function actionOf(rule: Value | undefined): ForeignKeyAction {
  switch (rule) {
    case "CASCADE":
      return "cascade"
    case "SET NULL":
      return "set-null"
    case "SET DEFAULT":
      return "set-default"
    default:
      return "no-action"
  }
}

/** The list of a key, which is created the first time. */
function listIn<K, T>(lists: Map<K, T[]>, key: K): T[] {
  const known = lists.get(key)
  if (known !== undefined) {
    return known
  }
  const list: T[] = []
  lists.set(key, list)
  return list
}
