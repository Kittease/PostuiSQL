// How PostgreSQL changes its tables: what the forms offer, the SQL of each change, and what to say
// before it runs.
import {
  type ColumnEdits,
  type ConstraintKind,
  type ForeignKey,
  type ForeignKeyAction,
  isCancelled,
  type NewColumn,
  type NewConstraint,
  type NewIndex,
  type NewIndexKey,
  type PlannedStatement,
  RefusedError,
  type RelationRef,
  type Row,
  ServerError,
  type StructureChange,
  type StructureOffers,
  type StructureOptions,
  type StructureRules,
  type TableParts,
} from "../../core/index.ts"
import { fragmentProblem } from "../../sql/fragment.ts"
import { postgresqlDialect } from "./dialect.ts"
import { type Ask, checkedName, chooseNames, constraintName, indexName } from "./structure-names.ts"

const { quoteIdentifier, relationName } = postgresqlDialect

/** Every version that we support has all of it. */
const offers: StructureOffers = {
  types: [
    ...["bigint", "integer", "smallint", "numeric", "numeric(10,2)", "real", "double precision"],
    ...["text", "varchar(255)", "char(1)", "boolean", "uuid", "jsonb", "json", "bytea"],
    ...["date", "time", "timestamp", "timestamptz", "interval", "inet", "cidr", "macaddr"],
    ...["text[]", "integer[]", "int4range", "numrange", "daterange", "tstzrange", "tsvector"],
  ],
  identities: ["by-default", "always"],
  computedColumns: true,
  conversions: true,
  constraints: ["primary-key", "unique", "check", "foreign-key"],
  foreignKeyActions: ["no-action", "restrict", "cascade", "set-null", "set-default"],
  indexMethods: ["btree", "hash", "gin", "gist", "brin", "spgist"],
  indexExpressions: true,
  indexConditions: true,
  missing: [],
}

/** What a change writes, and what to say of it. */
interface Draft {
  /** Those that change something. */
  readonly statements: readonly string[]
  readonly losses: readonly string[]
  readonly warnings: readonly string[]
  /** The tables that it waits for, as SQL names them. */
  readonly waitsFor: readonly string[]
}

/** A change that has nothing to say but its SQL. */
function draft(
  statements: readonly string[],
  waitsFor: readonly string[],
  losses: readonly string[] = [],
  warnings: readonly string[] = [],
): Draft {
  return { statements, losses, warnings, waitsFor }
}

/**
 * Anyone who comes after a change that waits for a table waits behind it. This ends with the
 * transaction, and only limits the wait: not the time that the change takes.
 */
const limitWait: PlannedStatement = { sql: "SET LOCAL lock_timeout = '5s'", changes: false }

/** `Engine.structure` of PostgreSQL. */
export const postgresqlStructure: StructureRules = {
  offers: () => offers,
  plan: async (connection, change, table, options: StructureOptions = {}) => {
    const { signal } = options
    const ask: Ask = async (sql, params) => (await connection.execute(sql, params, { signal })).rows
    const { statements, losses, warnings, waitsFor } = await draftOf(change, table, ask)
    return {
      before: [],
      statements: [limitWait, ...statements.map((sql) => ({ sql, changes: true }))],
      check: null,
      after: [],
      transaction: true,
      // The statements only name what changes: nothing that someone else did can be lost.
      unchanged: null,
      losses,
      warnings,
      inUse:
        waitsFor.length === 0
          ? null
          : `${[...new Set(waitsFor)].join(" or ")} is used by another session.`,
    }
  },
}

async function draftOf(
  change: StructureChange,
  table: TableParts | null,
  ask: Ask,
): Promise<Draft> {
  const name = relationName(change.relation)
  const foreignKeys = table?.foreignKeys ?? []
  switch (change.kind) {
    case "create-table":
      return createTable(change.relation, change.columns, change.constraints, ask)
    case "rename-table":
      return draft(
        [alter(name, [`RENAME TO ${nameOf(change.name)}`])],
        [name],
        [],
        [usersOf(change.relation.name)],
      )
    case "drop-table":
      return draft(
        [`DROP TABLE ${name}`],
        [name, ...relatives(foreignKeys.filter(({ from }) => relationName(from) === name))],
        [
          `The table ${name} is dropped, with ${rowsOf(table)}.`,
          ...(table?.relation.kind === "partitioned-table"
            ? await partitionLosses(change.relation, ask)
            : []),
        ],
      )
    case "add-column": {
      const { column } = change
      return draft(
        [alter(name, [`ADD COLUMN ${columnSql(column)}`])],
        [name],
        [],
        newColumnWarnings(name, column),
      )
    }
    case "change-column":
      return changeColumn(change.relation, change.column, change.to, table, ask)
    case "drop-column": {
      const { column, relation } = change
      const used = foreignKeys.filter((key) => usesColumn(key, relation, column))
      return draft(
        [alter(name, [`DROP COLUMN ${quoteIdentifier(column)}`])],
        [name, ...relatives(used)],
        [
          `The column ${column} is dropped, with its value in ${rowsOf(table)}.`,
          ...(await ask(columnPartsSql, [relation.schema, relation.name, column])).map(
            ([kind, part]) => `The ${kind} ${part} goes with it.`,
          ),
        ],
      )
    }
    case "add-index": {
      const { relation, index } = change
      const [chosen = ""] = await chooseNames(ask, relation, [indexName(relation.name, index)])
      return draft(
        [indexSql(name, chosen, index)],
        [name],
        [],
        [`Nobody can write in ${name} until the index is built.`],
      )
    }
    case "drop-index": {
      const { schema } = change.relation
      return draft(
        [`DROP INDEX ${relationName({ schema, name: change.name })}`],
        [name],
        [`The index ${change.name} is dropped.`],
      )
    }
    case "add-constraint": {
      const { relation, constraint } = change
      const columns = (table?.relation.columns ?? []).map((column) => column.name)
      const wanted = constraintName(relation.name, constraint, columns)
      const [chosen = ""] = await chooseNames(ask, relation, [wanted])
      const tables = [name]
      if (constraint.kind === "foreign-key") {
        tables.push(relationName(constraint.to))
      }
      return draft(
        [alter(name, [`ADD ${constraintSql(chosen, constraint)}`])],
        tables,
        [],
        [newConstraintWarning(constraint.kind, name, tables)],
      )
    }
    case "drop-constraint": {
      const { name: dropped, of } = change
      const isIndexed = of === "primary-key" || of === "unique"
      return draft(
        [alter(name, [`DROP CONSTRAINT ${quoteIdentifier(dropped)}`])],
        [
          name,
          ...relatives(
            foreignKeys.filter((key) => key.name === dropped && relationName(key.from) === name),
          ),
        ],
        [`The ${constraintWords[of]} ${dropped} is dropped${isIndexed ? ", with its index" : ""}.`],
      )
    }
  }
}

const constraintWords: Readonly<Record<ConstraintKind, string>> = {
  "primary-key": "primary key",
  unique: "unique constraint",
  check: "check",
  "foreign-key": "foreign key",
}

/** One `ALTER TABLE`, with a part on each line. */
function alter(table: string, parts: readonly string[]): string {
  return `ALTER TABLE ${table}\n  ${parts.join(",\n  ")}`
}

/** A new name as SQL. */
function nameOf(name: string): string {
  return quoteIdentifier(checkedName(name))
}

/** A list of columns between parentheses. */
function listOf(columns: readonly string[]): string {
  return `(${columns.map(quoteIdentifier).join(", ")})`
}

/** SQL that the user typed, which must not reach past its place. `what` names it in the refusal. */
function typed(sql: string, what: string): string {
  const problem = fragmentProblem(sql, postgresqlDialect)
  if (problem !== null) {
    throw new RefusedError(`Check ${what}. ${problem}`)
  }
  return sql.trim()
}

const typeOf = (type: string, column: string) => typed(type, `the type of ${column}`)
const defaultOf = (sql: string, column: string) => typed(sql, `the default of ${column}`)

/** The definition of a new column. */
function columnSql(column: NewColumn): string {
  const { name, type, nullable, defaultValue, identity, expression } = column
  const words = [nameOf(name), typeOf(type, name)]
  if (identity !== null) {
    // It never accepts NULL.
    words.push(`GENERATED ${identity === "always" ? "ALWAYS" : "BY DEFAULT"} AS IDENTITY`)
  } else if (expression !== null) {
    words.push(`GENERATED ALWAYS AS (${typed(expression, `the expression of ${name}`)}) STORED`)
  }
  if (!nullable && identity === null) {
    words.push("NOT NULL")
  }
  if (defaultValue !== null) {
    words.push(`DEFAULT ${defaultOf(defaultValue, name)}`)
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

function constraintSql(name: string, constraint: NewConstraint): string {
  const start = `CONSTRAINT ${quoteIdentifier(name)}`
  switch (constraint.kind) {
    case "primary-key":
      return `${start} PRIMARY KEY ${listOf(constraint.columns)}`
    case "unique":
      return `${start} UNIQUE ${listOf(constraint.columns)}`
    case "check":
      return `${start} CHECK (${typed(constraint.condition, "the condition of the check")})`
    case "foreign-key": {
      const { columns, to, referencedColumns, onUpdate, onDelete } = constraint
      const target = `${relationName(to)} ${listOf(referencedColumns)}`
      const actions =
        (onUpdate === "no-action" ? "" : ` ON UPDATE ${actionWords[onUpdate]}`) +
        (onDelete === "no-action" ? "" : ` ON DELETE ${actionWords[onDelete]}`)
      return `${start} FOREIGN KEY ${listOf(columns)} REFERENCES ${target}${actions}`
    }
  }
}

function indexSql(table: string, name: string, index: NewIndex): string {
  const { unique, method, keys, condition } = index
  const using = method === null ? "" : `USING ${quoteIdentifier(method)} `
  const where =
    condition === null ? "" : `\n  WHERE ${typed(condition, "the condition of the index")}`
  return `CREATE ${unique ? "UNIQUE " : ""}INDEX ${quoteIdentifier(name)}
  ON ${table} ${using}(${keys.map(keySql).join(", ")})${where}`
}

function keySql({ kind, text, descending }: NewIndexKey): string {
  const key =
    kind === "column" ? quoteIdentifier(text) : `(${typed(text, "the expression of the index")})`
  return descending ? `${key} DESC` : key
}

async function createTable(
  relation: RelationRef,
  columns: readonly NewColumn[],
  constraints: readonly NewConstraint[],
  ask: Ask,
): Promise<Draft> {
  checkedName(relation.name)
  const columnNames = columns.map(({ name }) => name)
  const names = await chooseNames(
    ask,
    relation,
    constraints.map((constraint) => constraintName(relation.name, constraint, columnNames)),
  )
  const parts = [
    ...columns.map(columnSql),
    ...constraints.map((constraint, index) => constraintSql(names[index] ?? "", constraint)),
  ]
  const name = relationName(relation)
  const referenced: string[] = []
  for (const constraint of constraints) {
    if (constraint.kind === "foreign-key" && relationName(constraint.to) !== name) {
      referenced.push(relationName(constraint.to))
    }
  }
  const body = parts.length === 0 ? "()" : `(\n  ${parts.join(",\n  ")}\n)`
  return draft([`CREATE TABLE ${name} ${body}`], referenced)
}

async function changeColumn(
  relation: RelationRef,
  column: string,
  to: ColumnEdits,
  table: TableParts | null,
  ask: Ask,
): Promise<Draft> {
  const name = relationName(relation)
  const quoted = quoteIdentifier(column)
  const old = table?.relation.columns.find((one) => one.name === column)
  if (old === undefined) {
    throw new RefusedError(`${name} has no column ${column}. Read its structure again.`)
  }
  // Values can be converted without another type.
  const type = to.type ?? (to.convertWith === null ? null : old.typeName)
  const parts: string[] = []
  const losses: string[] = []
  const warnings: string[] = []
  const waitsFor = [name]
  if (type !== null) {
    const written = typeOf(type, column)
    if (to.defaultValue !== null && old.defaultValue !== null) {
      // The server would have to convert it, and may not know how.
      parts.push(`ALTER COLUMN ${quoted} DROP DEFAULT`)
    }
    const types = await readTypes(relation, column, written, ask)
    const using =
      to.convertWith === null
        ? ""
        : ` USING ${typed(to.convertWith, `what ${column} is converted with`)}`
    parts.push(`ALTER COLUMN ${quoted} TYPE ${written}${types?.collate ?? ""}${using}`)
    warnings.push(`Nobody can read or write ${name} while its rows are converted.`)
    if (types !== null) {
      losses.push(...dateLosses(column, types))
      warnings.push(...conversionWarnings(types, old.typeName, written, using !== ""))
    }
    const keys = table?.foreignKeys ?? []
    waitsFor.push(...relatives(keys.filter((key) => usesColumn(key, relation, column))))
  } else if (to.nullable === false) {
    warnings.push(`Nobody can read or write ${name} while its rows are checked.`)
  }
  if (to.nullable !== null) {
    parts.push(`ALTER COLUMN ${quoted} ${to.nullable ? "DROP" : "SET"} NOT NULL`)
  }
  if (to.defaultValue !== null) {
    const { sql } = to.defaultValue
    if (sql !== null) {
      parts.push(`ALTER COLUMN ${quoted} SET DEFAULT ${defaultOf(sql, column)}`)
    } else if (type === null) {
      parts.push(`ALTER COLUMN ${quoted} DROP DEFAULT`)
    }
  }
  const statements = parts.length === 0 ? [] : [alter(name, parts)]
  if (to.name !== null) {
    // The server takes no other part beside this one. It is the last, so that what the user typed
    // can name the column as the table has it.
    statements.push(alter(name, [`RENAME COLUMN ${quoted} TO ${nameOf(to.name)}`]))
    warnings.push(usersOf(column))
  }
  if (statements.length === 0) {
    throw new RefusedError(`Nothing changes in ${column}. Change one of its fields first.`)
  }
  return draft(statements, waitsFor, losses, warnings)
}

/** A type that a column has or receives, as the catalog names it. */
interface KnownType {
  /** Such as `int8`, without a length or a precision. */
  readonly name: string
  /** `N` for a number, `D` for a date or a time. */
  readonly category: string
}

interface TypeChange {
  readonly from: KnownType
  readonly to: KnownType
  /** What keeps the collation of the column, or nothing when it has the one of its type. */
  readonly collate: string
}

/** A change of type gives the collation of the new type to a column that had another one. */
const typesSql = `
SELECT o.typname, o.typcategory, t.typname, t.typcategory,
  CASE WHEN a.attcollation <> o.typcollation AND t.typcollation <> 0
    THEN pg_catalog.quote_ident(cn.nspname) || '.' || pg_catalog.quote_ident(l.collname) END
FROM pg_catalog.pg_attribute AS a
  JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_type AS o ON o.oid = a.atttypid
  JOIN pg_catalog.pg_type AS t ON t.oid = pg_catalog.to_regtype($4)
  LEFT JOIN pg_catalog.pg_collation AS l ON l.oid = a.attcollation
  LEFT JOIN pg_catalog.pg_namespace AS cn ON cn.oid = l.collnamespace
WHERE n.nspname = $1 AND c.relname = $2 AND a.attname = $3 AND NOT a.attisdropped`

/** Null when the server does not know the type: it says so better when the change runs. */
async function readTypes(
  { schema, name }: RelationRef,
  column: string,
  type: string,
  ask: Ask,
): Promise<TypeChange | null> {
  let rows: readonly Row[]
  try {
    rows = await ask(typesSql, [schema, name, column, type])
  } catch (error) {
    // A type with a `COLLATE` of its own is not only the name of a type.
    if (error instanceof ServerError && !isCancelled(error)) {
      return null
    }
    throw error
  }
  const [row] = rows
  if (row === undefined) {
    return null
  }
  const [oldName, oldCategory, newName, newCategory, collation = null] = row
  return {
    from: { name: oldName ?? "", category: oldCategory ?? "" },
    to: { name: newName ?? "", category: newCategory ?? "" },
    collate: collation === null ? "" : ` COLLATE ${collation}`,
  }
}

/** What a date or a time no longer has in its new type. */
function dateLosses(column: string, { from, to }: TypeChange): string[] {
  if (!from.name.startsWith("timestamp")) {
    return []
  }
  if (to.name === "date") {
    return [`The time of day is removed from ${column}.`]
  }
  return to.name === "time" || to.name === "timetz" ? [`The day is removed from ${column}.`] : []
}

/** What a conversion can change without an error. */
function conversionWarnings(
  { from, to }: TypeChange,
  oldText: string,
  newText: string,
  isTyped: boolean,
): string[] {
  const warnings: string[] = []
  if (from.category === "N" && to.category === "N" && canRound(from, to, oldText, newText)) {
    warnings.push("Numbers can be rounded.")
  }
  if (from.category === "D" && to.category === "D") {
    if (!isTyped && from.name.endsWith("tz") !== to.name.endsWith("tz")) {
      warnings.push("Times are converted with the time zone of this session.")
    }
    if (to.name !== "date" && (sizeOf(newText) ?? 6) < (sizeOf(oldText) ?? 6)) {
      warnings.push("Fractions of a second can be rounded.")
    }
  }
  return warnings
}

const isInteger = ({ name }: KnownType) => /^int[248]$/.test(name)

/** Whether a number of a type can have more digits than another one keeps. */
function canRound(from: KnownType, to: KnownType, oldText: string, newText: string): boolean {
  if (isInteger(from) && (isInteger(to) || to.name === "numeric")) {
    return false
  }
  if (from.name !== to.name) {
    const isExact = from.name === "int2" || (from.name === "int4" && to.name === "float8")
    return !isExact && !(from.name === "float4" && to.name === "float8")
  }
  if (from.name !== "numeric") {
    return false
  }
  const room = scaleOf(newText)
  const had = scaleOf(oldText)
  return room !== null && (had === null || room < had)
}

/** The number in `timestamp(3)`, or the first one in `numeric(10,2)`. Null when there is none. */
function sizeOf(type: string): number | null {
  const size = /\(\s*(\d+)/.exec(type)?.[1]
  return size === undefined ? null : Number(size)
}

/** How many decimals a `numeric` keeps, or null for all of them. */
function scaleOf(type: string): number | null {
  const scale = /,\s*(-?\d+)\s*\)/.exec(type)?.[1]
  return scale === undefined ? (sizeOf(type) === null ? null : 0) : Number(scale)
}

/** What the server drops with a column, without a word. A `NOT NULL` is one of them since version 18. */
const columnPartsSql = `
WITH gone AS (
  SELECT d.classid, d.objid
  FROM pg_catalog.pg_depend AS d
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
    JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.deptype = 'a'
    AND n.nspname = $1 AND c.relname = $2 AND a.attname = $3
)
SELECT CASE k.contype WHEN 'p' THEN 'primary key' WHEN 'u' THEN 'unique constraint'
    WHEN 'f' THEN 'foreign key' WHEN 'c' THEN 'check' ELSE 'constraint' END AS kind,
  k.conname::pg_catalog.text AS name
FROM gone AS g JOIN pg_catalog.pg_constraint AS k ON k.oid = g.objid
WHERE g.classid = 'pg_catalog.pg_constraint'::pg_catalog.regclass AND k.contype <> 'n'
UNION
SELECT CASE c.relkind WHEN 'S' THEN 'sequence' ELSE 'index' END, c.relname
FROM gone AS g JOIN pg_catalog.pg_class AS c ON c.oid = g.objid
WHERE g.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
UNION
SELECT 'statistics object', s.stxname
FROM gone AS g JOIN pg_catalog.pg_statistic_ext AS s ON s.oid = g.objid
WHERE g.classid = 'pg_catalog.pg_statistic_ext'::pg_catalog.regclass
ORDER BY kind, name`

const partitionsSql = `
SELECT pg_catalog.count(*) - 1
FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL pg_catalog.pg_partition_tree(c.oid) AS p
WHERE n.nspname = $1 AND c.relname = $2`

async function partitionLosses({ schema, name }: RelationRef, ask: Ask): Promise<string[]> {
  const count = Number((await ask(partitionsSql, [schema, name]))[0]?.[0] ?? 0)
  if (count < 1) {
    return []
  }
  return [count === 1 ? "Its partition goes with it." : `Its ${count} partitions go with it.`]
}

/** How many rows a table has, in words. An estimate of 0 can be older than the rows. */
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
        : String(Math.round(count))
  return `about ${text} ${text === "1" ? "row" : "rows"}`
}

/** What follows a name that changes. Views and foreign keys follow by themselves. */
function usersOf(name: string): string {
  return `Programs and functions that use the name ${name} have to be changed.`
}

/** What others notice while a column is added. */
function newColumnWarnings(
  table: string,
  { defaultValue, identity, expression }: NewColumn,
): string[] {
  if (identity !== null || expression !== null) {
    return [`Nobody can read or write ${table} while its rows are written again.`]
  }
  // The server writes a constant once for all the rows. Only it knows whether a function gives one.
  return defaultValue?.includes("(")
    ? [
        `Nobody can read or write ${table} while its rows are written again, if each one gets its own default.`,
      ]
    : []
}

/** What others notice while a constraint is added. */
function newConstraintWarning(
  kind: ConstraintKind,
  table: string,
  tables: readonly string[],
): string {
  switch (kind) {
    case "primary-key":
    case "unique":
      return `Nobody can read or write ${table} until its index is built.`
    case "check":
      return `Nobody can read or write ${table} while its rows are checked.`
    case "foreign-key":
      return `Nobody can write in ${[...new Set(tables)].join(" or ")} while the rows are checked.`
  }
}

/** Both tables of some foreign keys: the server needs the two to change one of them. */
function relatives(foreignKeys: readonly ForeignKey[]): string[] {
  return foreignKeys.flatMap(({ from, to }) => [relationName(from), relationName(to)])
}

/** Whether a foreign key starts from a column, or points to it. */
function usesColumn(key: ForeignKey, relation: RelationRef, column: string): boolean {
  const name = relationName(relation)
  return (
    (relationName(key.from) === name && key.columns.includes(column)) ||
    (relationName(key.to) === name && key.referencedColumns.includes(column))
  )
}
