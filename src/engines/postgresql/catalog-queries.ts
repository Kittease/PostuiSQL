// The statements that read the system catalogs, and what their rows mean. They only use what
// PostgreSQL 14 has, and every name is qualified so that no object of the user can stand in.
import type {
  CatalogSnapshot,
  CheckConstraint,
  Column,
  EnumType,
  ForeignKey,
  ForeignKeyAction,
  Index,
  Key,
  Policy,
  PolicyCommand,
  Relation,
  RelationDetail,
  RelationKind,
  RelationRef,
  Schema,
  Trigger,
} from "../../core/catalog.ts"
import type { Connection } from "../../core/connection.ts"
import { PgError } from "../../core/errors.ts"
import type { Row, Value } from "../../core/result.ts"
import { createTypeRegistry } from "../../pg/types/index.ts"

/**
 * Leaves out the schemas nobody browses: the storage of long values, and the temporary tables of
 * other sessions. `n` is `pg_namespace`.
 */
const listedSchema = `(n.nspname !~ '^pg_(toast|temp_)' OR n.oid = pg_catalog.pg_my_temp_schema())`

/** Tables, partitioned tables, foreign tables, views and materialized views. `c` is `pg_class`. */
export const listedRelation = `c.relkind IN ('r', 'p', 'f', 'v', 'm')`

/** The names of the columns of a constraint, in its order. */
function columnNames(relation: string, numbers: string): string {
  return `(SELECT pg_catalog.array_agg(a.attname ORDER BY u.position)
    FROM pg_catalog.unnest(${numbers}) WITH ORDINALITY AS u (number, position)
      JOIN pg_catalog.pg_attribute AS a ON a.attrelid = ${relation} AND a.attnum = u.number)`
}

const databasesSql = `
SELECT d.datname FROM pg_catalog.pg_database AS d
WHERE d.datallowconn AND d.datconnlimit <> -2 -- what an interrupted DROP DATABASE leaves
ORDER BY d.datname`

const sessionSql = `
SELECT pg_catalog.current_database(), pg_catalog.current_schemas(true)`

const schemasSql = `
SELECT n.nspname, s.system
FROM pg_catalog.pg_namespace AS n
  CROSS JOIN LATERAL (SELECT n.nspname = 'information_schema'
    OR (n.nspname ~ '^pg_' AND n.oid <> pg_catalog.pg_my_temp_schema())) AS s (system)
WHERE ${listedSchema}
ORDER BY s.system, n.nspname`

/**
 * A count of -1 means that the table was never analyzed. Autovacuum never analyzes a partitioned
 * table itself, so its count is the sum of its partitions, as for the planner.
 */
const relationsSql = `
WITH RECURSIVE tree (root, member) AS (
  SELECT c.oid, c.oid FROM pg_catalog.pg_class AS c WHERE c.relkind = 'p'
  UNION ALL
  SELECT t.root, i.inhrelid
  FROM tree AS t JOIN pg_catalog.pg_inherits AS i ON i.inhparent = t.member
)
SELECT c.oid, n.nspname, c.relname, c.relkind, CASE
    WHEN c.relkind = 'v' THEN NULL
    WHEN c.relkind = 'p' THEN (
      SELECT pg_catalog.sum(m.reltuples::pg_catalog.float8)
      FROM tree AS t JOIN pg_catalog.pg_class AS m ON m.oid = t.member
      WHERE t.root = c.oid AND m.relkind <> 'p' AND m.reltuples >= 0)
    WHEN c.reltuples >= 0 THEN c.reltuples::pg_catalog.float8
  END, c.relrowsecurity, c.relforcerowsecurity
FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE ${listedRelation} AND ${listedSchema}
ORDER BY n.nspname, c.relname`

/** The expression of a generated column is stored like a default, but is not one. */
const columnsSql = `
SELECT a.attrelid, a.attnum, a.attname, a.atttypid,
  pg_catalog.format_type(a.atttypid, a.atttypmod),
  NOT (a.attnotnull OR (t.typtype = 'd' AND t.typnotnull)),
  CASE WHEN a.attgenerated = '' THEN pg_catalog.pg_get_expr(d.adbin, d.adrelid) END,
  a.attidentity, a.attgenerated <> ''
FROM pg_catalog.pg_attribute AS a
  JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_type AS t ON t.oid = a.atttypid
  LEFT JOIN pg_catalog.pg_attrdef AS d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE a.attnum > 0 AND NOT a.attisdropped AND ${listedRelation} AND ${listedSchema}
ORDER BY a.attrelid, a.attnum`

const keysSql = `
SELECT k.conrelid, k.contype, k.conname, ${columnNames("k.conrelid", "k.conkey")}
FROM pg_catalog.pg_constraint AS k
WHERE k.contype IN ('p', 'u') AND k.conrelid <> 0
ORDER BY k.conrelid, k.conname`

/**
 * A reference to a partitioned table is stored again for each of its partitions, under the
 * constraint the user wrote: only that one is kept. The copy that each partition of the referencing
 * table has is kept too, because that partition can be opened on its own.
 */
const foreignKeysSql = `
SELECT k.conname, n.nspname, c.relname, ${columnNames("k.conrelid", "k.conkey")},
  tn.nspname, tc.relname, ${columnNames("k.confrelid", "k.confkey")},
  k.confupdtype, k.confdeltype
FROM pg_catalog.pg_constraint AS k
  JOIN pg_catalog.pg_class AS c ON c.oid = k.conrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_class AS tc ON tc.oid = k.confrelid
  JOIN pg_catalog.pg_namespace AS tn ON tn.oid = tc.relnamespace
WHERE k.contype = 'f' AND ${listedSchema} AND NOT EXISTS (
  SELECT FROM pg_catalog.pg_constraint AS p WHERE p.oid = k.conparentid AND p.conrelid = k.conrelid)
ORDER BY n.nspname, c.relname, k.conname`

const enumsSql = `
SELECT t.oid, n.nspname, t.typname, (
  SELECT pg_catalog.array_agg(e.enumlabel ORDER BY e.enumsortorder)
  FROM pg_catalog.pg_enum AS e WHERE e.enumtypid = t.oid)
FROM pg_catalog.pg_type AS t JOIN pg_catalog.pg_namespace AS n ON n.oid = t.typnamespace
WHERE t.typtype = 'e' AND ${listedSchema}
ORDER BY n.nspname, t.typname`

/** The texts are those of the view `pg_policies`. The role 0 stands for every role. */
const policiesSql = `
SELECT p.polrelid, p.polname, p.polpermissive, CASE
    WHEN p.polroles = '{0}' THEN ARRAY['public'::pg_catalog.text]
    ELSE ARRAY(SELECT r.rolname::pg_catalog.text FROM pg_catalog.pg_roles AS r
      WHERE r.oid = ANY (p.polroles) ORDER BY r.rolname)
  END, p.polcmd, pg_catalog.pg_get_expr(p.polqual, p.polrelid),
  pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid)
FROM pg_catalog.pg_policy AS p
ORDER BY p.polrelid, p.polname`

/** Sent as one request, so that a snapshot takes one round trip whatever the number of tables. */
const snapshotSql = [
  sessionSql,
  schemasSql,
  relationsSql,
  columnsSql,
  keysSql,
  foreignKeysSql,
  enumsSql,
  policiesSql,
].join(";\n")

/**
 * The first row says that the relation exists. In `indoption`, 1 means descending and 2 means nulls
 * first. The triggers that a partition gets from its table are internal before PostgreSQL 15.
 */
const detailSql = `
WITH target AS (
  SELECT c.oid
  FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = $1 AND c.relname = $2 AND ${listedRelation}
)
SELECT 'relation' AS part, NULL::pg_catalog.name AS name, NULL::pg_catalog.bool AS is_primary,
  NULL::pg_catalog.bool AS flag, NULL::pg_catalog.name AS method, NULL::pg_catalog.text[] AS keys,
  NULL::pg_catalog.text AS definition
FROM target
UNION ALL
SELECT 'index', c.relname, i.indisprimary, i.indisunique, m.amname, ARRAY(
    SELECT pg_catalog.pg_get_indexdef(i.indexrelid, k, true) || CASE i.indoption[k - 1] & 3
      WHEN 1 THEN ' DESC NULLS LAST' WHEN 2 THEN ' NULLS FIRST' WHEN 3 THEN ' DESC' ELSE '' END
    FROM pg_catalog.generate_series(1, i.indnkeyatts) AS k ORDER BY k),
  pg_catalog.pg_get_indexdef(i.indexrelid)
FROM target AS t
  JOIN pg_catalog.pg_index AS i ON i.indrelid = t.oid
  JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_am AS m ON m.oid = c.relam
UNION ALL
SELECT 'check', k.conname, NULL, NULL, NULL, NULL, pg_catalog.pg_get_constraintdef(k.oid, true)
FROM target AS t JOIN pg_catalog.pg_constraint AS k ON k.conrelid = t.oid AND k.contype = 'c'
UNION ALL
SELECT 'trigger', g.tgname, NULL, g.tgenabled <> 'D', NULL, NULL, pg_catalog.pg_get_triggerdef(g.oid)
FROM target AS t JOIN pg_catalog.pg_trigger AS g ON g.tgrelid = t.oid
WHERE NOT g.tgisinternal OR (g.tgparentid <> 0 AND g.tgconstraint = 0)
ORDER BY part, is_primary DESC, name`

/** Reads the names of the databases that accept connections. */
export async function readDatabases(connection: Connection): Promise<readonly string[]> {
  const { rows } = await connection.execute(databasesSql, [])
  return rows.map(([name]) => name ?? "")
}

/** Reads the whole snapshot in one round trip. */
export async function readSnapshot(connection: Connection): Promise<CatalogSnapshot> {
  const results = await connection.query(snapshotSql)
  const rowsOf = (index: number): readonly Row[] => results[index]?.rows ?? []
  const session = rowsOf(0)[0]
  return {
    database: session?.[0] ?? "",
    schemas: rowsOf(1).map(
      ([name, system]): Schema => ({ name: name ?? "", system: isTrue(system) }),
    ),
    relations: toRelations(rowsOf(2), rowsOf(3), rowsOf(4), rowsOf(7)),
    foreignKeys: rowsOf(5).map(toForeignKey),
    enums: rowsOf(6).map(
      ([oid, schema, name, labels]): EnumType => ({
        oid: Number(oid),
        schema: schema ?? "",
        name: name ?? "",
        labels: toTexts(labels),
      }),
    ),
    searchPath: toTexts(session?.[1]),
  }
}

/** Reads the indexes, checks and triggers of a relation. Rejects when it does not exist. */
export async function readDetail(
  connection: Connection,
  relation: RelationRef,
): Promise<RelationDetail> {
  const { rows } = await connection.execute(detailSql, [relation.schema, relation.name])
  if (rows.length === 0) {
    throw missingRelation(relation)
  }
  const indexes: Index[] = []
  const checks: CheckConstraint[] = []
  const triggers: Trigger[] = []
  for (const [part, nameText, primary, flag, method, keys, definitionText] of rows) {
    const name = nameText ?? ""
    const definition = definitionText ?? ""
    if (part === "index") {
      indexes.push({
        name,
        unique: isTrue(flag),
        primary: isTrue(primary),
        method: method ?? "",
        keys: toTexts(keys),
        definition,
      })
    } else if (part === "check") {
      checks.push({ name, definition })
    } else if (part === "trigger") {
      triggers.push({ name, enabled: isTrue(flag), definition })
    }
  }
  return { indexes, checks, triggers }
}

/** The error of a relation that does not exist, as the server says it for a statement on it. */
export function missingRelation({ schema, name }: RelationRef): PgError {
  const message = `relation "${schema}.${name}" does not exist`
  return new PgError({ severity: "ERROR", code: "42P01", message })
}

/** Puts the columns, the keys and the policies in their relations, found by OID. */
function toRelations(
  relations: readonly Row[],
  columns: readonly Row[],
  keys: readonly Row[],
  policies: readonly Row[],
): Relation[] {
  const columnsOf = new Map<string, Column[]>()
  for (const row of columns) {
    append(columnsOf, row[0] ?? "", toColumn(row))
  }
  const primaryKeys = new Map<string, Key>()
  const uniqueKeysOf = new Map<string, Key[]>()
  for (const [oid, type, name, names] of keys) {
    const key: Key = { name: name ?? "", columns: toTexts(names) }
    if (type === "p") {
      primaryKeys.set(oid ?? "", key)
    } else {
      append(uniqueKeysOf, oid ?? "", key)
    }
  }
  const policiesOf = new Map<string, Policy[]>()
  for (const row of policies) {
    append(policiesOf, row[0] ?? "", toPolicy(row))
  }
  return relations.map((row): Relation => {
    const [oidText, schema, name, kind, estimate, enabled, forced] = row
    const oid = oidText ?? ""
    return {
      oid: Number(oid),
      kind: relationKinds[kind ?? ""] ?? "table",
      estimatedRows: estimate === null || estimate === undefined ? null : Number(estimate),
      columns: columnsOf.get(oid) ?? [],
      primaryKey: primaryKeys.get(oid) ?? null,
      uniqueKeys: uniqueKeysOf.get(oid) ?? [],
      rowSecurity: {
        enabled: isTrue(enabled),
        forced: isTrue(forced),
        policies: policiesOf.get(oid) ?? [],
      },
      schema: schema ?? "",
      name: name ?? "",
    }
  })
}

const relationKinds: Readonly<Record<string, RelationKind>> = {
  r: "table",
  p: "partitioned-table",
  f: "foreign-table",
  v: "view",
  m: "materialized-view",
}

function toColumn(row: Row): Column {
  const [, number, name, typeOid, typeName, nullable, defaultValue, identity, generated] = row
  return {
    number: Number(number),
    name: name ?? "",
    typeOid: Number(typeOid),
    typeName: typeName ?? "",
    nullable: isTrue(nullable),
    defaultValue: defaultValue ?? null,
    identity: identity === "a" ? "always" : identity === "d" ? "by-default" : null,
    generated: isTrue(generated),
  }
}

function toPolicy(row: Row): Policy {
  const [, name, permissive, roles, command, using, check] = row
  return {
    name: name ?? "",
    permissive: isTrue(permissive),
    roles: toTexts(roles),
    command: policyCommands[command ?? ""] ?? "ALL",
    using: using ?? null,
    check: check ?? null,
  }
}

const policyCommands: Readonly<Record<string, PolicyCommand>> = {
  "*": "ALL",
  r: "SELECT",
  a: "INSERT",
  w: "UPDATE",
  d: "DELETE",
}

function toForeignKey(row: Row): ForeignKey {
  const [name, schema, relation, columns, toSchema, toName, referenced, onUpdate, onDelete] = row
  return {
    name: name ?? "",
    from: { schema: schema ?? "", name: relation ?? "" },
    columns: toTexts(columns),
    to: { schema: toSchema ?? "", name: toName ?? "" },
    referencedColumns: toTexts(referenced),
    onUpdate: foreignKeyActions[onUpdate ?? ""] ?? "no-action",
    onDelete: foreignKeyActions[onDelete ?? ""] ?? "no-action",
  }
}

const foreignKeyActions: Readonly<Record<string, ForeignKeyAction>> = {
  a: "no-action",
  r: "restrict",
  c: "cascade",
  n: "set-null",
  d: "set-default",
}

function append<T>(lists: Map<string, T[]>, key: string, item: T): void {
  const list = lists.get(key)
  if (list === undefined) {
    lists.set(key, [item])
  } else {
    list.push(item)
  }
}

/** Reads a boolean. False for NULL. */
export function isTrue(value: Value | undefined): boolean {
  return value === "t"
}

const textArray = createTypeRegistry().codec(1009)

/** Reads an array of texts or names. None for NULL, as `array_agg` gives without rows. */
function toTexts(value: Value | undefined): string[] {
  const list = textArray.decode(value ?? "{}")
  const texts: string[] = []
  for (const element of list.kind === "array" ? list.elements : []) {
    if (element?.kind === "text") {
      texts.push(element.text)
    }
  }
  return texts
}
