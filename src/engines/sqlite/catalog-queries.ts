// The statements that read `sqlite_schema` and the PRAGMA functions, and what their rows mean.
// SQLite has no numbers for what it holds: they come from the connection, as those of the results do.
import type {
  CatalogSnapshot,
  CheckConstraint,
  Column,
  ForeignKey,
  ForeignKeyAction,
  Index,
  Key,
  Relation,
  RelationDetail,
  RelationRef,
  Schema,
  Trigger,
} from "../../core/catalog.ts"
import type { Connection } from "../../core/connection.ts"
import { RefusedError, ServerError } from "../../core/errors.ts"
import type { Row, Value } from "../../core/result.ts"
import { fileOf } from "./connection.ts"
import {
  constraintsOf,
  indexConditionOf,
  indexKeysOf,
  type TableConstraints,
  terminated,
  triggerTargetOf,
} from "./definition.ts"
import { sqliteDialect } from "./dialect.ts"
import { statementError } from "./errors.ts"
import { quoteIdentifier } from "./keywords.ts"
import { folded, type Numbers, rowid } from "./numbers.ts"
import { sqliteConnectionOf } from "./service.ts"

/** The schema of the temporary tables, which SQLite only has once there are some. */
const temporary = "temp"

const schemasSql = "SELECT name FROM pragma_database_list ORDER BY seq"

/**
 * Leaves out the tables of SQLite itself, such as `sqlite_sequence`. `l` is `pragma_table_list`,
 * where those that a virtual table keeps for itself are of the type `shadow`.
 */
const listedRelation =
  "l.type IN ('table', 'view', 'virtual') AND lower(substr(l.name, 1, 7)) <> 'sqlite_'"

const relationsSql = `
SELECT l.schema, l.name, l.type, l.wr FROM pragma_table_list AS l
WHERE ${listedRelation} ORDER BY l.schema, l.name`

/** Those it leaves out, with the names that the columns of a result give to them. */
const unlistedSql = `
SELECT l.schema, CASE l.name WHEN 'sqlite_schema' THEN 'sqlite_master'
  WHEN 'sqlite_temp_schema' THEN 'sqlite_temp_master' ELSE l.name END
FROM pragma_table_list AS l WHERE NOT (${listedRelation})`

/** The schemas where `ANALYZE` ran. */
const analyzedSql = "SELECT l.schema FROM pragma_table_list AS l WHERE l.name = 'sqlite_stat1'"

const columnValues = `c.name, c.type, c."notnull", c.dflt_value, c.pk, c.hidden`

/** The columns of every table, or of every view and virtual table. */
function columnsSql(ofTables: boolean): string {
  return `
SELECT l.schema, l.name, ${columnValues}
FROM pragma_table_list AS l JOIN pragma_table_xinfo(l.name, l.schema) AS c
WHERE ${listedRelation} AND l.type ${ofTables ? "=" : "<>"} 'table'
ORDER BY l.schema, l.name, c.cid`
}

const columnsOfOneSql = `
SELECT ?2, ?1, ${columnValues} FROM pragma_table_xinfo(?1, ?2) AS c ORDER BY c.cid`

/** The indexes that the constraints made. The last one made has the number 0. */
const keysSql = `
SELECT l.schema, l.name, i.name, i.origin, c.name
FROM pragma_table_list AS l
  JOIN pragma_index_list(l.name, l.schema) AS i
  JOIN pragma_index_info(i.name, l.schema) AS c
WHERE ${listedRelation} AND l.type = 'table' AND i.origin IN ('pk', 'u')
ORDER BY l.schema, l.name, i.seq DESC, c.seqno`

/** The last foreign key of a table has the number 0. */
const foreignKeysSql = `
SELECT l.schema, l.name, f.id, f."table", f."from", f."to", f.on_update, f.on_delete
FROM pragma_table_list AS l JOIN pragma_foreign_key_list(l.name, l.schema) AS f
WHERE ${listedRelation} AND l.type = 'table'
ORDER BY l.schema, l.name, f.id DESC, f.seq`

/** The statements of the tables that can have a constraint with a name. */
function namingSql(schema: string): string {
  return `
SELECT ${quoteText(schema)}, name, sql FROM ${quoteIdentifier(schema)}.sqlite_schema
WHERE type = 'table' AND sql LIKE '%constraint%'`
}

/**
 * How many rows `ANALYZE` counted: the first number of `stat`. That of an index with a condition can
 * be smaller.
 */
function countsSql(schema: string): string {
  return `
SELECT ${quoteText(schema)}, tbl, max(CAST(stat AS INTEGER))
FROM ${quoteIdentifier(schema)}.sqlite_stat1 GROUP BY tbl`
}

/** Every relation with a name. The first one is what the name means without a schema. */
const namedSql = `
SELECT l.schema, l.name FROM pragma_table_list(?1) AS l
  JOIN pragma_database_list AS d ON d.name = l.schema
ORDER BY d.name <> '${temporary}', d.seq`

const indexesSql = `
SELECT i.name, i."unique", i.origin, c.name, c."desc", c.coll
FROM pragma_index_list(?1, ?2) AS i JOIN pragma_index_xinfo(i.name, ?2) AS c
WHERE c.key = 1 ORDER BY i.origin <> 'pk', i.name, c.seqno`

/** A relation and what belongs to it, in the order of their creation. */
function objectsSql(schema: string): string {
  return `
SELECT type, name, sql FROM ${quoteIdentifier(schema)}.sqlite_schema
WHERE tbl_name = ?1 COLLATE NOCASE AND sql IS NOT NULL ORDER BY rowid`
}

function quoteText(text: string): string {
  return sqliteDialect.literal(text, 0, "condition")
}

/** Always rejects: a file is one database. */
export async function readDatabases(): Promise<readonly string[]> {
  throw new RefusedError(
    "A SQLite file is one database. To read another file, connect with a profile that has its path.",
  )
}

async function rowsOf(
  connection: Connection,
  sql: string,
  params: readonly Value[] = [],
): Promise<readonly Row[]> {
  return (await connection.execute(sql, params)).rows
}

/** The names of the schemas: `main`, `temp` if it is used, and the attached files. */
async function readSchemas(connection: Connection): Promise<readonly string[]> {
  return (await rowsOf(connection, schemasSql)).map(([name]) => name ?? "")
}

/** Reads the whole snapshot. */
export async function readSnapshot(connection: Connection): Promise<CatalogSnapshot> {
  const { numbers, target } = sqliteConnectionOf(connection)
  const schemas = await readSchemas(connection)
  const relationRows = await rowsOf(connection, relationsSql)
  const parts: RelationParts = {
    columns: byTable(numbers, [
      ...(await rowsOf(connection, columnsSql(true))),
      ...(await readOtherColumns(connection, relationRows)),
    ]),
    keys: byTable(numbers, await rowsOf(connection, keysSql)),
    counts: byTable(numbers, await readCounts(connection)),
    constraints: new Map(
      (await rowsOf(connection, schemas.map(namingSql).join("\nUNION ALL"))).map((row) => [
        tableOf(numbers, row),
        constraintsOf(row[2] ?? ""),
      ]),
    ),
  }
  const relations = relationRows.map((row) => toRelation(row, parts, numbers))
  const foreignKeyRows = byTable(numbers, await rowsOf(connection, foreignKeysSql))
  return {
    database: fileOf(target),
    schemas: schemas.map((name): Schema => ({ name, system: false })),
    relations,
    foreignKeys: toForeignKeys(relations, foreignKeyRows, parts.constraints, numbers),
    enums: [],
    // Where SQLite looks for a name without a schema, in its order.
    searchPath: [
      ...schemas.filter((name) => name === temporary),
      ...schemas.filter((name) => name !== temporary),
    ],
    unlisted: (await rowsOf(connection, unlistedSql)).map((row) => tableOf(numbers, row)),
  }
}

/**
 * Reads the columns of the views and of the virtual tables. SQLite has to understand them for that,
 * and one that it no longer can, such as a view of a table that is gone, makes the statement fail.
 * Then they are read one by one, and those have no columns.
 */
async function readOtherColumns(
  connection: Connection,
  relations: readonly Row[],
): Promise<readonly Row[]> {
  const others = relations.filter(([, , type]) => type !== "table")
  if (others.length === 0) {
    return []
  }
  const all = await rowsUnlessBroken(connection, columnsSql(false), [])
  if (all !== null) {
    return all
  }
  const rows: Row[] = []
  for (const [schema = null, name = null] of others) {
    rows.push(...((await rowsUnlessBroken(connection, columnsOfOneSql, [name, schema])) ?? []))
  }
  return rows
}

/** The rows of a statement, or null when SQLite does not understand what it reads. */
async function rowsUnlessBroken(
  connection: Connection,
  sql: string,
  params: readonly Value[],
): Promise<readonly Row[] | null> {
  try {
    return await rowsOf(connection, sql, params)
  } catch (error) {
    if (error instanceof ServerError && error.code === "SQLITE_ERROR") {
      return null
    }
    throw error
  }
}

async function readCounts(connection: Connection): Promise<readonly Row[]> {
  const analyzed = await rowsOf(connection, analyzedSql)
  if (analyzed.length === 0) {
    return []
  }
  const parts = analyzed.map(([schema]) => countsSql(schema ?? ""))
  return rowsOf(connection, parts.join("\nUNION ALL"))
}

/** What the relations are made of, by the number of each. */
interface RelationParts {
  readonly columns: ReadonlyMap<number, readonly Row[]>
  readonly keys: ReadonlyMap<number, readonly Row[]>
  readonly counts: ReadonlyMap<number, readonly Row[]>
  /** Only of the tables that can have a constraint with a name. */
  readonly constraints: ReadonlyMap<number, TableConstraints>
}

/** The number of the table that the first two values of a row name. */
function tableOf(numbers: Numbers, [schema, name]: Row): number {
  return numbers.table(schema ?? "", name ?? "")
}

function byTable(numbers: Numbers, rows: readonly Row[]): ReadonlyMap<number, readonly Row[]> {
  const found = new Map<number, Row[]>()
  for (const row of rows) {
    const table = tableOf(numbers, row)
    const others = found.get(table)
    if (others === undefined) {
      found.set(table, [row])
    } else {
      others.push(row)
    }
  }
  return found
}

/** @param row a row of `relationsSql`. */
function toRelation(row: Row, parts: RelationParts, numbers: Numbers): Relation {
  const [schema, name, type] = row
  const oid = tableOf(numbers, row)
  const columns = parts.columns.get(oid) ?? []
  const constraints = parts.constraints.get(oid) ?? null
  const indexes = toIndexedKeys(parts.keys.get(oid) ?? [])
  const keyIndex = indexes.find(({ primary }) => primary) ?? null
  const keyColumns = columns
    .filter(([, , , , , , position]) => position !== "0")
    .toSorted((a, b) => Number(a[6]) - Number(b[6]))
    .map(([, , column]) => column ?? "")
  const isKeyed = keyColumns.length > 0
  // Its key is then the number of the row itself, which SQLite gives when it is missing. A table
  // that is `WITHOUT ROWID` always has an index, and so has an `INTEGER PRIMARY KEY DESC`.
  // The indexes of a virtual table are its own business: nothing is known of its key.
  const isNumbered = type === "table" && isKeyed && keyIndex === null
  const [count] = parts.counts.get(oid) ?? []
  return {
    oid,
    kind: type === "view" ? "view" : "table",
    estimatedRows: count === undefined ? null : Number(count[2]),
    columns: columns
      // Those that a virtual table hides are not in `SELECT *`, nor are they values of a row.
      .filter(([, , , , , , , hidden]) => hidden !== "1")
      .map((column) => toColumn(column, oid, isNumbered, numbers)),
    primaryKey: isKeyed
      ? {
          name: constraints?.primaryKey ?? keyIndex?.name ?? "primary key",
          columns: keyColumns,
        }
      : null,
    uniqueKeys: toUniqueKeys(indexes, constraints),
    rowSecurity: { enabled: false, forced: false, policies: [] },
    // A virtual table gives its rows the numbers it wants, and a column can take the name.
    rowNumber:
      type === "table" &&
      !isKeyed &&
      !columns.some(([, , column]) => folded(column ?? "") === rowid.name)
        ? rowid
        : null,
    schema: schema ?? "",
    name: name ?? "",
  }
}

/** @param isNumbered whether the primary key of its table is the number of the row. */
function toColumn(row: Row, table: number, isNumbered: boolean, numbers: Numbers): Column {
  const [, , columnName, type, notNull, defaultValue, position, hidden] = row
  const name = columnName ?? ""
  const isNumber = isNumbered && position !== "0"
  return {
    number: numbers.column(table, name),
    name,
    typeOid: numbers.type(type ?? null),
    typeName: type ?? "",
    // Any other primary key can be NULL in SQLite, unless it says `NOT NULL`.
    nullable: notNull === "0" && !isNumber,
    defaultValue: defaultValue ?? null,
    identity: isNumber ? "by-default" : null,
    generated: hidden === "2" || hidden === "3",
  }
}

/** An index that a constraint made. */
interface IndexedKey {
  readonly name: string
  readonly primary: boolean
  readonly columns: string[]
}

/** @param rows those of `keysSql` for one table. */
function toIndexedKeys(rows: readonly Row[]): readonly IndexedKey[] {
  const keys: IndexedKey[] = []
  for (const [, , index, origin, column] of rows) {
    const last = keys.at(-1)
    if (last !== undefined && last.name === index) {
      last.columns.push(column ?? "")
    } else {
      keys.push({ name: index ?? "", primary: origin === "pk", columns: [column ?? ""] })
    }
  }
  return keys
}

/** Under the names that the constraints have, or those of their indexes. */
function toUniqueKeys(
  indexes: readonly IndexedKey[],
  constraints: TableConstraints | null,
): readonly Key[] {
  const isSame = (a: readonly string[], b: readonly string[]) =>
    a.join("\0").toLowerCase() === b.join("\0").toLowerCase()
  return indexes
    .filter(({ primary }) => !primary)
    .map(({ name, columns }): Key => {
      const written = constraints?.uniques.find((unique) => isSame(unique.columns, columns))
      return { name: written?.name ?? name, columns }
    })
}

/**
 * SQLite does not check what a foreign key points to before it needs it: the table can be missing,
 * and then only what is written is known.
 */
function toForeignKeys(
  relations: readonly Relation[],
  rows: ReadonlyMap<number, readonly Row[]>,
  constraints: ReadonlyMap<number, TableConstraints>,
  numbers: Numbers,
): readonly ForeignKey[] {
  const byNumber = new Map(relations.map((relation) => [relation.oid, relation]))
  const found: ForeignKey[] = []
  for (const { oid, schema, name } of relations) {
    const names = constraints.get(oid)?.foreignKeys ?? []
    const used = new Set<string>()
    const keys = Map.groupBy(rows.get(oid) ?? [], ([, , id]) => Number(id))
    for (const [id, parts] of keys) {
      const [first = []] = parts
      const [, , , parentName, , , onUpdate, onDelete] = first
      const parent = byNumber.get(numbers.table(schema, parentName ?? ""))
      const columns = parts.map(([, , , , from]) => from ?? "")
      // The name that `PRAGMA foreign_key_check` gives it. Two can have the same name in SQLite.
      const written = names.length === keys.size ? names[names.length - 1 - id] : null
      const keyName =
        written === null || written === undefined || used.has(written)
          ? `foreign key ${id}`
          : written
      used.add(keyName)
      found.push({
        name: keyName,
        from: { schema, name },
        columns,
        to: { schema, name: parent?.name ?? parentName ?? "" },
        referencedColumns: referencedBy(parts, parent, numbers),
        onUpdate: foreignKeyActions[onUpdate ?? ""] ?? "no-action",
        onDelete: foreignKeyActions[onDelete ?? ""] ?? "no-action",
      })
    }
  }
  return found
}

/**
 * The columns that a foreign key points to: the primary key when it does not say. None when that is
 * not known, or has another count of columns, which SQLite refuses when it checks a row.
 */
function referencedBy(
  parts: readonly Row[],
  parent: Relation | undefined,
  numbers: Numbers,
): readonly string[] {
  const written = parts.flatMap(([, , , , , to]) => (typeof to === "string" ? [to] : []))
  if (written.length === 0) {
    const key = parent?.primaryKey?.columns ?? []
    return key.length === parts.length ? key : []
  }
  return written.map((name) => {
    const number = parent === undefined ? 0 : numbers.column(parent.oid, name)
    return parent?.columns.find((column) => column.number === number)?.name ?? name
  })
}

const foreignKeyActions: Readonly<Record<string, ForeignKeyAction>> = {
  "NO ACTION": "no-action",
  RESTRICT: "restrict",
  CASCADE: "cascade",
  "SET NULL": "set-null",
  "SET DEFAULT": "set-default",
}

/** What `sqlite_schema` has of a relation. */
interface StoredRelation {
  /** With the case that they were created with. */
  readonly schema: string
  readonly name: string
  /** The schema where a name without one finds such a relation. */
  readonly firstSchema: string
  /** The rows of `objectsSql`. */
  readonly objects: readonly Row[]
}

/** Rejects when the relation does not exist. */
async function readStored(
  connection: Connection,
  { schema, name }: RelationRef,
): Promise<StoredRelation> {
  const { numbers } = sqliteConnectionOf(connection)
  const named = await rowsOf(connection, namedSql, [name])
  const wanted = numbers.table(schema, name)
  const [foundSchema, foundName] = named.find((row) => tableOf(numbers, row) === wanted) ?? []
  const firstSchema = named[0]?.[0]
  if (typeof foundSchema !== "string" || typeof foundName !== "string") {
    throw missingRelation({ schema, name })
  }
  const objects = await rowsOf(connection, objectsSql(foundSchema), [foundName])
  const schemaOfName = firstSchema ?? foundSchema
  return {
    schema: foundSchema,
    name: foundName,
    firstSchema: schemaOfName,
    objects:
      foundSchema === temporary
        ? objects.filter(([type, , sql]) => {
            return type !== "trigger" || targetOf(numbers, sql, schemaOfName) === wanted
          })
        : objects,
  }
}

/**
 * The number of the table of a temporary trigger. It can be on a table of any schema, and the one
 * that has its name in `temp` may not be it.
 */
function targetOf(numbers: Numbers, sql: Value | undefined, firstSchema: string): number {
  const { schema, name } = triggerTargetOf(sql ?? "")
  return numbers.table(schema ?? firstSchema, name)
}

/** The error of a relation that does not exist, as SQLite says it for a statement on it. */
function missingRelation({ schema, name }: RelationRef): Error {
  const message = `no such table: ${schema}.${name}`
  return statementError({ reason: "sqlite", code: 1, message }, 0)
}

/** Reads the indexes, checks and triggers of a relation. Rejects when it does not exist. */
export async function readDetail(
  connection: Connection,
  relation: RelationRef,
): Promise<RelationDetail> {
  const stored = await readStored(connection, relation)
  const { schema, name, objects } = stored
  const statements = new Map<string, string>()
  const triggers: Trigger[] = []
  let checks: readonly CheckConstraint[] = []
  for (const [type, objectName, sql] of objects) {
    if (type === "index") {
      statements.set(objectName ?? "", sql ?? "")
    } else if (type === "trigger") {
      triggers.push({ name: objectName ?? "", enabled: true, definition: sql ?? "" })
    } else if (type === "table" && !/^CREATE VIRTUAL /i.test(sql ?? "")) {
      checks = constraintsOf(sql ?? "").checks
    }
  }
  triggers.push(...(await readTemporaryTriggers(connection, stored)))
  return {
    indexes: toIndexes(await rowsOf(connection, indexesSql, [name, schema]), statements),
    checks,
    triggers: triggers.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  }
}

/** The triggers that this session has on a relation of a file. */
async function readTemporaryTriggers(
  connection: Connection,
  { schema, name, firstSchema }: StoredRelation,
): Promise<readonly Trigger[]> {
  // To read this schema creates it.
  if (schema === temporary || !(await readSchemas(connection)).includes(temporary)) {
    return []
  }
  const { numbers } = sqliteConnectionOf(connection)
  const table = numbers.table(schema, name)
  return (await rowsOf(connection, objectsSql(temporary), [name]))
    .filter(([type, , sql]) => type === "trigger" && targetOf(numbers, sql, firstSchema) === table)
    .map(([, trigger, sql]) => ({ name: trigger ?? "", enabled: true, definition: sql ?? "" }))
}

/**
 * @param rows those of `indexesSql`.
 * @param statements the `CREATE INDEX` of each index. One that a constraint made has none.
 */
function toIndexes(
  rows: readonly Row[],
  statements: ReadonlyMap<string, string>,
): readonly Index[] {
  return [...Map.groupBy(rows, ([name]) => name ?? "")].map(([name, parts]): Index => {
    const [, unique, origin] = parts[0] ?? []
    const statement = statements.get(name)
    const primary = origin === "pk"
    const keys = statement === undefined ? parts.map(toIndexKey) : indexKeysOf(statement)
    return {
      name,
      unique: unique === "1",
      primary,
      // The only kind that SQLite has.
      method: "btree",
      keys,
      definition: statement ?? `${primary ? "PRIMARY KEY" : "UNIQUE"} (${keys.join(", ")})`,
      condition: statement === undefined ? null : indexConditionOf(statement),
    }
  })
}

/** Writes a column of an index. */
function toIndexKey([, , , column, descending, collation]: Row): string {
  return [
    quoteIdentifier(column ?? ""),
    ...(collation === "BINARY" ? [] : [`COLLATE ${quoteIdentifier(collation ?? "")}`]),
    ...(descending === "1" ? ["DESC"] : []),
  ].join(" ")
}

/**
 * Reads the statements that `sqlite_schema` keeps for a relation, its indexes and its triggers, as
 * they are. They never name their schema, and do not say that a table is temporary. Rejects when
 * the relation does not exist.
 */
export async function readDdl(connection: Connection, relation: RelationRef): Promise<string> {
  const { objects } = await readStored(connection, relation)
  const textsOf = (isWanted: (type: Value | undefined) => boolean) =>
    objects.filter(([type]) => isWanted(type)).map(([, , sql]) => terminated(sql ?? ""))
  const groups = [
    textsOf((type) => type === "table" || type === "view"),
    textsOf((type) => type === "index"),
    textsOf((type) => type === "trigger"),
  ]
  const texts = groups.filter((group) => group.length > 0).map((group) => group.join("\n"))
  return `${texts.join("\n\n")}\n`
}
