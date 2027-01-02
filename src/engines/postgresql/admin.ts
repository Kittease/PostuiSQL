// The sizes, the roles and the grants of PostgreSQL. The user reads these statements, so their names
// are not qualified as those of `catalog-queries.ts`. `pg_catalog` comes first in the search path, but
// an operator of the user still wins when it fits the types better: the casts make every type exact.
import type { AdminRules } from "../../core/index.ts"
import { postgresqlSessions } from "./sessions.ts"

const chart = "-- @chart hbar-stacked x=name y=total_mb"

const systemSchemas = "('pg_catalog', 'pg_toast', 'information_schema')"

/** A partitioned table stores nothing: its partitions do. A count of -1 means never analyzed. */
const tablesSql = `${chart}
SELECT n.nspname AS schema, c.relname AS name,
  round(pg_total_relation_size(c.oid)::numeric / 1048576.0, 1) AS total_mb,
  pg_table_size(c.oid) AS data_bytes,
  pg_indexes_size(c.oid) AS index_bytes,
  pg_total_relation_size(c.oid) AS total_bytes,
  nullif(c.reltuples::bigint, -1) AS estimated_rows
FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'm') -- tables and materialized views
  AND n.nspname NOT IN ${systemSchemas}
ORDER BY total_bytes DESC, schema, name`

const indexesSql = `${chart}
SELECT n.nspname AS schema, i.relname AS name, t.relname AS table,
  round(pg_relation_size(i.oid)::numeric / 1048576.0, 1) AS total_mb,
  pg_relation_size(i.oid) AS total_bytes
FROM pg_index AS x
  JOIN pg_class AS i ON i.oid = x.indexrelid
  JOIN pg_class AS t ON t.oid = x.indrelid
  JOIN pg_namespace AS n ON n.oid = i.relnamespace
WHERE i.relkind = 'i'
  AND n.nspname NOT IN ${systemSchemas}
ORDER BY total_bytes DESC, schema, name`

/** `pg_database_size` fails for a database that the role may not connect to. */
const databasesSql = `${chart}
SELECT name, round(total_bytes::numeric / 1048576.0, 1) AS total_mb, total_bytes
FROM (
  SELECT datname AS name, CASE
      WHEN has_database_privilege(oid, 'CONNECT') OR pg_has_role('pg_read_all_stats', 'USAGE')
      THEN pg_database_size(oid)
    END AS total_bytes
  FROM pg_database
) AS d
ORDER BY total_bytes DESC NULLS LAST, name`

const rolesSql = `SELECT r.rolname AS name, r.rolsuper AS superuser, r.rolcanlogin AS login,
  r.rolcreatedb AS create_database, r.rolcreaterole AS create_role,
  r.rolreplication AS replication, r.rolbypassrls AS bypass_rls,
  nullif(r.rolconnlimit, -1) AS connection_limit, r.rolvaliduntil AS valid_until,
  (SELECT string_agg(DISTINCT g.rolname::text, ', ')
    FROM pg_auth_members AS m JOIN pg_roles AS g ON g.oid = m.roleid
    WHERE m.member = r.oid) AS member_of
FROM pg_roles AS r
WHERE r.rolname::text !~ '^pg_'
ORDER BY name`

/**
 * An object without an `acl` has the default one. That of a database lets everybody connect, and those
 * of the others only name the owner. Older servers keep the `acl` of a dropped column.
 */
const grantsSql = `SELECT coalesce(r.rolname, 'PUBLIC') AS grantee, o.kind, o.schema, o.name, o.column,
  a.privilege_type AS privilege, a.is_grantable AS grantable
FROM (
  SELECT 'database' AS kind, NULL AS schema, datname AS name, NULL AS column, datdba AS owner,
    coalesce(datacl, acldefault('d', datdba)) AS acl
  FROM pg_database WHERE datname = current_database()
  UNION ALL
  SELECT 'schema', NULL, nspname, NULL, nspowner, nspacl
  FROM pg_namespace WHERE nspname NOT IN ${systemSchemas}
  UNION ALL
  SELECT CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view'
      WHEN 'S' THEN 'sequence' WHEN 'f' THEN 'foreign table' ELSE 'table' END,
    n.nspname, c.relname, NULL, c.relowner, c.relacl
  FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname NOT IN ${systemSchemas}
  UNION ALL
  SELECT 'column', n.nspname, c.relname, t.attname, c.relowner, t.attacl
  FROM pg_attribute AS t
    JOIN pg_class AS c ON c.oid = t.attrelid
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
  WHERE t.attacl IS NOT NULL AND NOT t.attisdropped
    AND n.nspname NOT IN ${systemSchemas}
) AS o
  CROSS JOIN aclexplode(o.acl) AS a
  LEFT JOIN pg_roles AS r ON r.oid = a.grantee
WHERE a.grantee <> o.owner
ORDER BY grantee, kind, schema, name, o.column, privilege`

/** What the admin screens read from PostgreSQL. */
export const postgresqlAdmin: AdminRules = {
  sizes: {
    tables: { sql: tablesSql, missing: "" },
    indexes: { sql: indexesSql, missing: "" },
    databases: { sql: databasesSql, missing: "" },
  },
  roles: { sql: rolesSql, missing: "" },
  grants: { sql: grantsSql, missing: "" },
  sessions: postgresqlSessions,
  withoutSessions: "",
}
