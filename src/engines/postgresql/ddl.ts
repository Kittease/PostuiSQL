// The SQL that creates a relation again, rebuilt from the system catalogs. As for the snapshot, the
// statements only use what PostgreSQL 14 has, and every name is qualified.
import type { RelationRef } from "../../core/catalog.ts"
import type { Connection } from "../../core/connection.ts"
import { quoteIdentifier, quoteLiteral } from "../../core/quote.ts"
import type { Row } from "../../core/result.ts"
import { isTrue, listedRelation, missingRelation } from "./catalog-queries.ts"
import { postgresqlDialect } from "./dialect.ts"

/**
 * Without a search path, the server qualifies every name it writes, so the text means the same on
 * any connection. The path is put back at the end because the user may have a transaction open;
 * outside of one, these settings end with the request.
 */
const clearPathSql = `
SELECT pg_catalog.set_config('postuisql.search_path', pg_catalog.current_setting('search_path'), true),
  pg_catalog.set_config('search_path', '', true)`

const restorePathSql = `
SELECT pg_catalog.set_config('search_path', pg_catalog.current_setting('postuisql.search_path'), true)`

/** The word between `CREATE` and `TABLE` or `SEQUENCE`. */
function persistence(relation: string): string {
  return `CASE ${relation}.relpersistence WHEN 't' THEN 'TEMPORARY ' WHEN 'u' THEN 'UNLOGGED ' ELSE '' END`
}

/** Writes options stored as `name=value`, for `WITH (...)`. */
function storageOptions(options: string): string {
  return `(SELECT pg_catalog.string_agg(pg_catalog.quote_ident(o.option_name) || '=' ||
      CASE WHEN pg_catalog.quote_ident(o.option_value) = o.option_value THEN o.option_value
        ELSE pg_catalog.quote_literal(o.option_value) END, ', ')
    FROM pg_catalog.pg_options_to_table(${options}) AS o)`
}

/** Writes options stored as `name=value`, for the `OPTIONS (...)` of a foreign table. */
function foreignOptions(options: string): string {
  return `(SELECT pg_catalog.string_agg(pg_catalog.quote_ident(o.option_name) || ' ' ||
      pg_catalog.quote_literal(o.option_value), ', ')
    FROM pg_catalog.pg_options_to_table(${options}) AS o)`
}

/** The OID of a relation, as a subquery. */
function oidOf({ schema, name }: RelationRef): string {
  return `(SELECT c.oid
    FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = ${quoteLiteral(schema)} AND c.relname = ${quoteLiteral(name)}
      AND ${listedRelation})`
}

function relationSql(target: string): string {
  return `
SELECT c.relkind, ${persistence("c")}, c.relispartition,
  (SELECT pg_catalog.string_agg(i.inhparent::pg_catalog.regclass::pg_catalog.text, ', '
      ORDER BY i.inhseqno)
    FROM pg_catalog.pg_inherits AS i WHERE i.inhrelid = c.oid),
  pg_catalog.pg_get_expr(c.relpartbound, c.oid),
  CASE WHEN c.relkind = 'p' THEN pg_catalog.pg_get_partkeydef(c.oid) END,
  (SELECT pg_catalog.quote_ident(m.amname)
    FROM pg_catalog.pg_am AS m WHERE m.oid = c.relam AND m.amname <> 'heap'),
  ${storageOptions("c.reloptions")},
  pg_catalog.quote_ident(s.srvname), ${foreignOptions("f.ftoptions")},
  CASE WHEN c.relkind IN ('v', 'm') THEN pg_catalog.pg_get_viewdef(c.oid, true) END,
  c.relispopulated
FROM pg_catalog.pg_class AS c
  LEFT JOIN pg_catalog.pg_foreign_table AS f ON f.ftrelid = c.oid
  LEFT JOIN pg_catalog.pg_foreign_server AS s ON s.oid = f.ftserver
WHERE c.oid = ${target}`
}

/**
 * The columns a table inherits come with `INHERITS`, but a partition is created on its own and has
 * them all. PostgreSQL 18 names the NOT NULL constraints: the name is null when it is the default.
 */
function columnsSql(target: string): string {
  return `
SELECT a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod), ${foreignOptions("a.attfdwoptions")},
  CASE WHEN a.attcollation <> 0 AND a.attcollation <> t.typcollation
    THEN a.attcollation::pg_catalog.regcollation::pg_catalog.text END,
  pg_catalog.pg_get_expr(d.adbin, d.adrelid, true), a.attgenerated, a.attidentity, a.attnotnull,
  (SELECT k.conname FROM pg_catalog.pg_constraint AS k
    WHERE k.conrelid = c.oid AND k.contype = 'n' AND k.conkey[1] = a.attnum
      AND k.conname <> pg_catalog.concat(c.relname, '_', a.attname, '_not_null')),
  a.attnum
FROM pg_catalog.pg_attribute AS a
  JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_type AS t ON t.oid = a.atttypid
  LEFT JOIN pg_catalog.pg_attrdef AS d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE a.attrelid = ${target} AND a.attnum > 0 AND NOT a.attisdropped
  AND (a.attislocal OR c.relispartition)
ORDER BY a.attnum`
}

/** Leaves out what the server adds by itself for the partitions of a referenced table. */
function constraintsSql(target: string): string {
  return `
SELECT k.conname, pg_catalog.pg_get_constraintdef(k.oid, true)
FROM pg_catalog.pg_constraint AS k JOIN pg_catalog.pg_class AS c ON c.oid = k.conrelid
WHERE k.conrelid = ${target} AND k.contype IN ('p', 'u', 'x', 'c', 'f')
  AND (k.conislocal OR c.relispartition)
  AND NOT EXISTS (SELECT FROM pg_catalog.pg_constraint AS p
    WHERE p.oid = k.conparentid AND p.conrelid = k.conrelid)
ORDER BY pg_catalog.strpos('puxcf', k.contype::pg_catalog.text), k.conname`
}

/**
 * The sequences that number the rows of a column: `i` for those of an identity, `a` for those of a
 * `serial`. Options are left out when they have their default.
 */
function sequencesSql(target: string): string {
  return `
SELECT d.refobjsubid, d.deptype, ${persistence("c")}, c.oid::pg_catalog.regclass,
  CASE WHEN q.seqtypid <> 20 THEN pg_catalog.format_type(q.seqtypid, NULL) END,
  pg_catalog.concat_ws(' ',
    CASE WHEN q.seqincrement <> 1 THEN 'INCREMENT BY ' || q.seqincrement END,
    CASE WHEN q.seqmin <> b.low THEN 'MINVALUE ' || q.seqmin END,
    CASE WHEN q.seqmax <> b.high THEN 'MAXVALUE ' || q.seqmax END,
    CASE WHEN q.seqstart <> CASE WHEN q.seqincrement > 0 THEN q.seqmin ELSE q.seqmax END
      THEN 'START WITH ' || q.seqstart END,
    CASE WHEN q.seqcache <> 1 THEN 'CACHE ' || q.seqcache END,
    CASE WHEN q.seqcycle THEN 'CYCLE' END)
FROM pg_catalog.pg_depend AS d
  JOIN pg_catalog.pg_sequence AS q ON q.seqrelid = d.objid
  JOIN pg_catalog.pg_class AS c ON c.oid = q.seqrelid
  CROSS JOIN LATERAL (SELECT CASE q.seqtypid
    WHEN 21 THEN 32767 WHEN 23 THEN 2147483647 ELSE 9223372036854775807 END) AS m (most)
  CROSS JOIN LATERAL (SELECT CASE WHEN q.seqincrement > 0 THEN 1 ELSE -m.most - 1 END,
    CASE WHEN q.seqincrement > 0 THEN m.most ELSE -1 END) AS b (low, high)
WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
  AND d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
  AND d.refobjid = ${target} AND d.refobjsubid > 0 AND d.deptype IN ('a', 'i')
ORDER BY d.refobjsubid, c.relname`
}

/** Leaves out the indexes that come with a constraint, and those whose creation failed. */
function indexesSql(target: string): string {
  return `
SELECT pg_catalog.pg_get_indexdef(i.indexrelid, 0, true)
FROM pg_catalog.pg_index AS i JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
WHERE i.indrelid = ${target} AND (i.indisvalid OR c.relkind = 'I') AND NOT EXISTS (
  SELECT FROM pg_catalog.pg_constraint AS k
  WHERE k.conindid = i.indexrelid AND k.contype IN ('p', 'u', 'x'))
ORDER BY c.relname`
}

/** Leaves out the triggers that a partition gets from its table. */
function triggersSql(target: string): string {
  return `
SELECT pg_catalog.pg_get_triggerdef(g.oid, true), g.tgname,
  CASE g.tgenabled WHEN 'D' THEN 'DISABLE' WHEN 'R' THEN 'ENABLE REPLICA' WHEN 'A' THEN 'ENABLE ALWAYS' END
FROM pg_catalog.pg_trigger AS g
WHERE g.tgrelid = ${target} AND NOT g.tgisinternal AND g.tgparentid = 0
ORDER BY g.tgname`
}

/**
 * Reads the SQL that creates a relation, with its indexes, its triggers and the sequences of its
 * `serial` columns. Rejects when the relation does not exist.
 *
 * The types, functions and other tables it uses have to exist where the SQL runs. It does not tell
 * the owner, privileges, comments, row security, rules, tablespaces and statistics settings.
 */
export async function readDdl(connection: Connection, relation: RelationRef): Promise<string> {
  const target = oidOf(relation)
  const statements = [
    clearPathSql,
    relationSql(target),
    columnsSql(target),
    constraintsSql(target),
    sequencesSql(target),
    indexesSql(target),
    triggersSql(target),
    restorePathSql,
  ]
  const results = await connection.query(statements.join(";\n"))
  const rowsOf = (index: number): readonly Row[] => results[index]?.rows ?? []
  const main = rowsOf(1)[0]
  if (main === undefined) {
    throw missingRelation(relation)
  }

  const [kind, persistent, isPartition, parents, bound] = main
  // The schema of temporary tables has another name in each session.
  const name =
    persistent === "TEMPORARY "
      ? quoteIdentifier(relation.name)
      : postgresqlDialect.relationName(relation)
  const sequences = rowsOf(4)
  const owned = sequences.filter(([, dependency]) => dependency === "a")
  const table = `${kind === "f" ? "FOREIGN " : ""}TABLE`
  const groups = [
    owned.map(createSequence),
    [
      kind === "v" || kind === "m"
        ? createView(name, main)
        : createTable(name, main, [
            ...rowsOf(2).map((column) => describeColumn(column, sequences)),
            ...rowsOf(3).map(
              ([constraint, definition]) =>
                `CONSTRAINT ${quoteIdentifier(constraint ?? "")} ${definition}`,
            ),
          ]),
    ],
    owned.map(([number, , , sequence]) => {
      const column = rowsOf(2).find((row) => row[9] === number)?.[0] ?? ""
      return `ALTER SEQUENCE ${sequence} OWNED BY ${name}.${quoteIdentifier(column)};`
    }),
    rowsOf(5).map(([definition]) => `${definition};`),
    // After the indexes, so that those of the partitioned table find theirs.
    isTrue(isPartition) ? [`ALTER TABLE ${parents} ATTACH PARTITION ${name} ${bound};`] : [],
    rowsOf(6).flatMap(([definition, trigger, state]) => [
      `${definition};`,
      ...(state === null || state === undefined
        ? []
        : [`ALTER ${table} ${name} ${state} TRIGGER ${quoteIdentifier(trigger ?? "")};`]),
    ]),
  ]
  const texts = groups.filter((group) => group.length > 0).map((group) => group.join("\n"))
  return `${texts.join("\n\n")}\n`
}

function createSequence([, , persistent, name, type, options]: Row): string {
  const words = [`CREATE ${persistent}SEQUENCE ${name}`]
  if (type !== null) words.push(`AS ${type}`)
  if (options) words.push(options)
  return `${words.join(" ")};`
}

/** @param row a row of `relationSql`. */
function createView(name: string, row: Row): string {
  const [kind, persistent, , , , , method, options, , , definition, populated] = row
  const materialized = kind === "m"
  const words = [`CREATE ${persistent}${materialized ? "MATERIALIZED " : ""}VIEW ${name}`]
  if (method) words.push(`USING ${method}`)
  if (options) words.push(`WITH (${options})`)
  const query = (definition ?? "").replace(/;$/, "")
  const end = materialized && !isTrue(populated) ? "\nWITH NO DATA" : ""
  return `${words.join(" ")} AS\n${query}${end};`
}

/**
 * @param row a row of `relationSql`.
 * @param items the columns and the constraints.
 */
function createTable(name: string, row: Row, items: readonly string[]): string {
  const [kind, persistent, isPartition, parents, , key, method, options, server, foreign] = row
  const what = kind === "f" ? "FOREIGN TABLE" : `${persistent}TABLE`
  const clauses = [
    `CREATE ${what} ${name} (${items.length === 0 ? "" : `\n  ${items.join(",\n  ")}\n`})`,
  ]
  if (parents && !isTrue(isPartition)) clauses.push(`INHERITS (${parents})`)
  if (key) clauses.push(`PARTITION BY ${key}`)
  if (method) clauses.push(`USING ${method}`)
  if (options) clauses.push(`WITH (${options})`)
  if (server) clauses.push(`SERVER ${server}`)
  if (foreign) clauses.push(`OPTIONS (${foreign})`)
  return `${clauses.join("\n")};`
}

/** @param row a row of `columnsSql`. */
function describeColumn(row: Row, sequences: readonly Row[]): string {
  const [name, type, foreign, collation, value, generated, identity, notNull, notNullName] = row
  const words = [`${quoteIdentifier(name ?? "")} ${type}`]
  if (foreign) words.push(`OPTIONS (${foreign})`)
  if (collation) words.push(`COLLATE ${collation}`)
  // From PostgreSQL 17, a partition is numbered by its table and has no sequence of its own.
  const sequence = sequences.find(([number, kind]) => number === row[9] && kind === "i")
  if (sequence !== undefined) {
    const options = sequence[5] ? ` (${sequence[5]})` : ""
    words.push(`GENERATED ${identity === "a" ? "ALWAYS" : "BY DEFAULT"} AS IDENTITY${options}`)
  } else if (generated) {
    words.push(`GENERATED ALWAYS AS (${value}) ${generated === "v" ? "VIRTUAL" : "STORED"}`)
  } else if (value !== null) {
    words.push(`DEFAULT ${value}`)
  }
  if (isTrue(notNull)) {
    if (notNullName) words.push(`CONSTRAINT ${quoteIdentifier(notNullName)}`)
    words.push("NOT NULL")
  }
  return words.join(" ")
}
