// How SQLite changes its tables: what the forms offer, the SQL of each change, and what to say before
// it runs. Only what SQLite does in place is here. The rest needs the table to be created again.
import {
  type Connection,
  type ExpectedText,
  type NewIndex,
  type PlannedStatement,
  RefusedError,
  type RelationRef,
  type Row,
  type StructureChange,
  type StructureOffers,
  type StructureOptions,
  type StructureRules,
  type TableParts,
  type Value,
} from "../../core/index.ts"
import { namesIn, triggerTargetOf } from "./definition.ts"
import { sqliteDialect } from "./dialect.ts"
import { quoteIdentifier } from "./keywords.ts"
import { folded } from "./numbers.ts"
import { columnSql, indexName, indexSql, newName, tableSql } from "./structure-sql.ts"
import { typeNumbers } from "./values.ts"

const { relationName } = sqliteDialect

/** The schema of the file that the connection opened. */
const main = "main"
const temporary = "temp"

const oneMethod = "SQLite has one kind of index, so there is no method to choose."

const offers: StructureOffers = {
  types: [
    ...["INTEGER", "TEXT", "REAL", "NUMERIC", "BLOB", "BOOLEAN", "DATE", "DATETIME", "TIMESTAMP"],
    ...["JSON", "VARCHAR(255)", "DECIMAL(10,2)", "DOUBLE", "BIGINT", "ANY"],
  ],
  identities: ["by-default"],
  computedColumns: true,
  conversions: false,
  constraints: ["primary-key", "unique", "check", "foreign-key"],
  foreignKeyActions: ["no-action", "restrict", "cascade", "set-null", "set-default"],
  indexMethods: [],
  indexExpressions: true,
  indexConditions: true,
  missing: [
    {
      form: "new-column",
      sentence:
        "SQLite only numbers the rows of a new table, in a primary key of the type INTEGER.",
    },
    { form: "change-column", sentence: again("To change more than the name of a column") },
    { form: "index", sentence: oneMethod },
  ],
}

/** Says that a change is not one that SQLite does in place. `aim` starts the sentence. */
function again(aim: string): string {
  return `${aim}, SQLite needs the table to be created again, which the forms cannot do yet. Write the statements in the SQL panel.`
}

/** Asks the file, and gives its rows. */
type Ask = (sql: string, params?: readonly Value[]) => Promise<readonly Row[]>

/** A table of the file, as it is now. */
interface StoredTable {
  /** With the case that it was created with. */
  readonly name: string
  /** Its `CREATE TABLE`, as the file keeps it. */
  readonly sql: string
}

/** A setting of the session that a change needs. */
interface Setting {
  readonly name: "foreign_keys" | "legacy_alter_table"
  readonly on: boolean
}

/** What a change writes, and what to say of it. */
interface Draft {
  readonly statements: readonly PlannedStatement[]
  readonly setting: Setting | null
  readonly unchanged: ExpectedText | null
  readonly losses: readonly string[]
  readonly warnings: readonly string[]
}

/**
 * With `legacy_alter_table`, a new name would not reach the foreign keys, the views and the triggers
 * that use the old one.
 */
const followNames: Setting = { name: "legacy_alter_table", on: false }

/** `Engine.structure` of SQLite. */
export const sqliteStructure: StructureRules = {
  offers: () => offers,
  plan: async (connection, change, table, options: StructureOptions = {}) => {
    const ask = asker(connection, options)
    checkSchema(change.relation)
    const { statements, setting, unchanged, losses, warnings } =
      change.kind === "create-table"
        ? createTable(tableSql(change.relation, change.columns, change.constraints), change)
        : await draftOf(change, table, await readTable(change.relation, ask), ask)
    const isSet = setting === null || (await readSetting(setting, ask)) === setting.on
    return {
      before: isSet ? [] : [settingSql(setting, setting.on)],
      statements,
      check: null,
      after: isSet ? [] : [settingSql(setting, !setting.on)],
      transaction: true,
      unchanged,
      losses,
      warnings,
    }
  },
}

function asker(connection: Connection, { signal }: StructureOptions): Ask {
  return async (sql, params = []) => (await connection.execute(sql, params, { signal })).rows
}

async function readSetting({ name }: Setting, ask: Ask): Promise<boolean> {
  return (await ask(`PRAGMA ${name}`))[0]?.[0] === "1"
}

function settingSql({ name }: Setting, on: boolean): string {
  return `PRAGMA ${name} = ${on ? "ON" : "OFF"}`
}

function textOf(text: string): string {
  return sqliteDialect.literal(text, typeNumbers.text, "condition")
}

/** Refuses what is not in the file of the connection. */
function checkSchema(relation: RelationRef): void {
  const schema = folded(relation.schema)
  if (schema === temporary) {
    throw new RefusedError(
      `${relationName(relation)} is a temporary table, and the forms only change those of the file. Write the statement in the SQL panel.`,
    )
  }
  if (schema !== main) {
    throw new RefusedError(
      `${relationName(relation)} is in an attached file, and the forms only change the tables of the file that the profile opens. Open that file by itself, or write the statement in the SQL panel.`,
    )
  }
}

/** Reads a table of the file. Refuses what the forms cannot change. */
async function readTable(relation: RelationRef, ask: Ask): Promise<StoredTable> {
  const shown = relationName(relation)
  const [row] = await ask(
    `SELECT type, name, sql FROM main.sqlite_schema
WHERE name = ?1 COLLATE NOCASE AND type IN ('table', 'view')`,
    [relation.name],
  )
  if (row === undefined) {
    throw new RefusedError(`There is no table ${shown} any more. Read the tables again.`)
  }
  const [type, name, sql] = row
  if (type === "view") {
    throw new RefusedError("The forms only change tables. Write the statement in the SQL panel.")
  }
  if (/^CREATE VIRTUAL /i.test(sql ?? "")) {
    throw new RefusedError(
      `${shown} is a virtual table: the module that stores it decides what can change in it. Write the statement in the SQL panel.`,
    )
  }
  const trigger = await temporaryTriggerOf(relation, ask)
  if (trigger !== null) {
    throw new RefusedError(
      `${shown} has the temporary trigger ${trigger}, which a change could drop or break. Drop it first, or connect again.`,
    )
  }
  return { name: name ?? "", sql: sql ?? "" }
}

/** The name of a trigger that the session has on a table of the file, or null. */
async function temporaryTriggerOf({ name }: RelationRef, ask: Ask): Promise<string | null> {
  const schemas = await ask(`SELECT 1 FROM pragma_database_list WHERE name = '${temporary}'`)
  if (schemas.length === 0) {
    // To read this schema creates it.
    return null
  }
  const objects = await ask(
    "SELECT type, name, sql FROM temp.sqlite_schema WHERE tbl_name = ?1 COLLATE NOCASE",
    [name],
  )
  // A temporary table takes the name, when a trigger does not say the schema.
  const isHidden = objects.some(([type]) => type === "table" || type === "view")
  const found = objects.find(([type, , sql]) => {
    if (type !== "trigger") {
      return false
    }
    const { schema } = triggerTargetOf(sql ?? "")
    return schema === null ? !isHidden : folded(schema) === main
  })
  return found?.[1] ?? null
}

/** A change that SQLite does in place. */
type InPlace = Exclude<StructureChange, { readonly kind: "create-table" }>

function draft(
  sql: string,
  unchanged: ExpectedText,
  losses: readonly string[],
  warnings: readonly string[],
  setting: Setting | null = null,
): Draft {
  return { statements: [{ sql, changes: true }], setting, unchanged, losses, warnings }
}

/** The definition of a table, which must be the same when the plan runs. */
function sameTable({ name, sql }: StoredTable): ExpectedText {
  return {
    sql: `SELECT sql FROM main.sqlite_schema WHERE type = 'table' AND name = ${textOf(name)}`,
    text: sql,
  }
}

async function draftOf(
  change: InPlace,
  table: TableParts | null,
  stored: StoredTable,
  ask: Ask,
): Promise<Draft> {
  const { relation } = change
  const name = relationName(relation)
  const alter = (part: string) => `ALTER TABLE ${name}\n  ${part}`
  switch (change.kind) {
    case "rename-table":
      return draft(
        alter(`RENAME TO ${newName(change.name)}`),
        sameTable(stored),
        [],
        [usersOf(relation.name)],
        followNames,
      )
    case "drop-table":
      return dropTable(relation, table, stored, ask)
    case "add-column": {
      const { column } = change
      if (column.identity !== null) {
        throw new RefusedError(
          `SQLite only numbers the rows of a new table, in its primary key. Add ${column.name} without a number.`,
        )
      }
      return draft(alter(`ADD COLUMN ${columnSql(column, null)}`), sameTable(stored), [], [])
    }
    case "change-column": {
      const { column } = change
      const { name: renamed, type, convertWith, nullable, defaultValue } = change.to
      if (type !== null || convertWith !== null || nullable !== null || defaultValue !== null) {
        throw new RefusedError(again(`To change more than the name of ${column}`))
      }
      if (renamed === null) {
        throw new RefusedError(`Nothing changes in ${column}. Change its name first.`)
      }
      return draft(
        alter(`RENAME COLUMN ${quoteIdentifier(column)} TO ${newName(renamed)}`),
        sameTable(stored),
        [],
        [usersOf(column)],
        followNames,
      )
    }
    case "drop-column": {
      const { column } = change
      await checkUnused(stored, column, ask)
      return draft(
        alter(`DROP COLUMN ${quoteIdentifier(column)}`),
        sameTable(stored),
        [`The column ${column} is dropped, with its value in ${rowsOf(table)}.`],
        ["Nobody can write in the file while the rows are written again."],
        followNames,
      )
    }
    case "add-index":
      return addIndex(relation, change.index, stored, ask)
    case "drop-index":
      return dropIndex(relation, change.name, stored, ask)
    case "add-constraint":
      throw new RefusedError(again(`To add a constraint to ${name}`))
    case "drop-constraint":
      throw new RefusedError(again(`To drop a constraint of ${name}`))
  }
}

/** What follows a name that changes. Views, triggers and foreign keys follow by themselves. */
function usersOf(name: string): string {
  return `Programs that use the name ${name} have to be changed.`
}

/** @param sql its `CREATE TABLE`. */
function createTable(
  sql: string,
  { relation, constraints }: Extract<StructureChange, { readonly kind: "create-table" }>,
): Draft {
  const statements = [{ sql, changes: true }]
  if (constraints.some(({ kind }) => kind === "foreign-key")) {
    // SQLite accepts a foreign key to columns that are no key, and then refuses each new row. This
    // refuses it at once. The table has no row yet.
    const check = `PRAGMA main.foreign_key_check(${quoteIdentifier(relation.name)})`
    statements.push({ sql: check, changes: false })
  }
  return { statements, setting: null, unchanged: null, losses: [], warnings: [] }
}

/** The foreign keys of the other tables of the file that point to a table. */
function referencesSql(name: string): string {
  return `SELECT l.name, f.id, group_concat(f."from", ', ') AS columns
FROM pragma_table_list AS l JOIN pragma_foreign_key_list(l.name, l.schema) AS f
WHERE l.schema = 'main' AND l.type = 'table' AND l.name <> ${textOf(name)}
  AND f."table" = ${textOf(name)} COLLATE NOCASE
GROUP BY l.name, f.id ORDER BY l.name, f.id`
}

async function dropTable(
  relation: RelationRef,
  table: TableParts | null,
  stored: StoredTable,
  ask: Ask,
): Promise<Draft> {
  const name = relationName(relation)
  const references = await ask(referencesSql(stored.name))
  const [first] = references
  if (first !== undefined) {
    const [child, id, columns] = first
    const others = references.length - 1
    const more =
      others === 0 ? "" : `, and so ${others === 1 ? "does 1 other" : `do ${others} others`}`
    // With `ON DELETE CASCADE`, SQLite deletes them without a word.
    throw new RefusedError(
      `${name} cannot be dropped: ${keyName(table, child ?? "", columns ?? "", id ?? "")} of ${relationName({ schema: main, name: child ?? "" })} (${columns}) points to it${more}. The rows there would be deleted, or point to nothing. Drop what points to it first.`,
    )
  }
  const readers: string[] = []
  for (const [type, reader, sql] of await ask(
    `SELECT type, name, sql FROM main.sqlite_schema
WHERE type IN ('view', 'trigger') AND tbl_name <> ?1 COLLATE NOCASE ORDER BY type DESC, name`,
    [stored.name],
  )) {
    if (namesIn(sql ?? "").has(folded(stored.name))) {
      readers.push(`The ${type} ${reader} names it, and can stop working.`)
    }
  }
  return draft(
    `DROP TABLE ${name}`,
    {
      // Also when another program makes a table that points to it.
      sql: `SELECT sql || ' ' || (SELECT count(*) FROM (${referencesSql(stored.name)}))
FROM main.sqlite_schema WHERE type = 'table' AND name = ${textOf(stored.name)}`,
      text: `${stored.sql} 0`,
    },
    [`The table ${name} is dropped, with ${rowsOf(table)}.`],
    readers,
    // SQLite deletes the rows first, and a row that another one references could refuse it.
    (await pointsToItself(stored, ask)) ? { name: "foreign_keys", on: false } : null,
  )
}

/** The name of a foreign key as the Structure tab shows it. */
function keyName(table: TableParts | null, from: string, columns: string, id: string): string {
  const known = (table?.foreignKeys ?? []).find(
    (key) => key.from.name === from && key.columns.join(", ") === columns,
  )
  const name = known?.name ?? `foreign key ${id}`
  return name.startsWith("foreign key ") ? name : `the foreign key ${name}`
}

async function pointsToItself({ name }: StoredTable, ask: Ask): Promise<boolean> {
  const rows = await ask(
    `SELECT 1 FROM pragma_foreign_key_list(?1, 'main') WHERE "table" = ?1 COLLATE NOCASE`,
    [name],
  )
  return rows.length > 0
}

/** What a column is in: an index that was created, or what only creating the table again can change. */
const usesSql = `
SELECT i.origin, i.name FROM pragma_index_list(?1, 'main') AS i
  JOIN pragma_index_xinfo(i.name, 'main') AS c
WHERE c.key = 1 AND c.name = ?2 COLLATE NOCASE
UNION ALL
SELECT 'pk', NULL FROM pragma_table_xinfo(?1, 'main') WHERE pk > 0 AND name = ?2 COLLATE NOCASE
UNION ALL
SELECT 'fk', NULL FROM pragma_foreign_key_list(?1, 'main') WHERE "from" = ?2 COLLATE NOCASE`

/**
 * Refuses to drop a column that a key or an index has. SQLite refuses it too, with less to go on. It
 * also refuses one that a check, a computed column, a view or a trigger uses, and says which.
 */
async function checkUnused({ name }: StoredTable, column: string, ask: Ask): Promise<void> {
  const uses = await ask(usesSql, [name, column])
  const [origin, index] = uses.find(([kind]) => kind !== "c") ?? uses[0] ?? []
  switch (origin) {
    case "c":
      throw new RefusedError(`The index ${index} uses ${column}. Drop the index first.`)
    case "pk":
      throw new RefusedError(again(`To drop ${column}, which is in the primary key`))
    case "u":
      throw new RefusedError(again(`To drop ${column}, which is in a unique constraint`))
    case "fk":
      throw new RefusedError(again(`To drop ${column}, which is in a foreign key`))
  }
}

async function addIndex(
  relation: RelationRef,
  index: NewIndex,
  stored: StoredTable,
  ask: Ask,
): Promise<Draft> {
  if (index.method !== null) {
    throw new RefusedError(oneMethod)
  }
  const rows = index.name === null ? await ask("SELECT name FROM main.sqlite_schema") : []
  const taken = rows.map(([name]) => name ?? "")
  return draft(
    indexSql(relation, indexName(relation.name, index, taken), index),
    sameTable(stored),
    [],
    ["Nobody can write in the file until the index is built."],
  )
}

async function dropIndex(
  relation: RelationRef,
  name: string,
  stored: StoredTable,
  ask: Ask,
): Promise<Draft> {
  const [row] = await ask(
    `SELECT name, sql FROM main.sqlite_schema
WHERE type = 'index' AND name = ?1 COLLATE NOCASE AND tbl_name = ?2 COLLATE NOCASE`,
    [name, stored.name],
  )
  if (row === undefined) {
    throw new RefusedError(
      `${relationName(relation)} has no index ${name}. Read its structure again.`,
    )
  }
  const [found, sql = null] = row
  if (sql === null) {
    throw new RefusedError(again(`The index ${name} belongs to a constraint. To drop a constraint`))
  }
  return draft(
    `DROP INDEX ${relationName({ schema: main, name })}`,
    {
      sql: `SELECT sql FROM main.sqlite_schema WHERE type = 'index' AND name = ${textOf(found ?? "")}`,
      text: sql,
    },
    [`The index ${name} is dropped.`],
    [],
  )
}

/** How many rows a table has, in words. The count is that of `ANALYZE`, if it ran. */
function rowsOf(table: TableParts | null): string {
  const count = table?.relation.estimatedRows ?? 0
  if (count < 1) {
    return "all its rows"
  }
  // As in the Schema panel. From 999,500 on, thousands would be rounded to `1000k`.
  const text =
    count >= 999_500
      ? `${(count / 1e6).toFixed(1)}M`
      : count >= 1000
        ? `${(count / 1000).toFixed(1)}k`
        : String(count)
  return `about ${text} ${text === "1" ? "row" : "rows"}`
}
