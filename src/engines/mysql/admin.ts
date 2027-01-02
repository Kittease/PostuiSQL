// The sizes, the accounts and the grants of MySQL and MariaDB, which answer the same statements. The
// sizes are those of the statistics, which `ANALYZE TABLE` counts again.
//
// MariaDB compares the names of `information_schema` whatever their case, and both servers do so for
// the accounts: a `CAST` to `BINARY` keeps `Shop` and `shop` apart in a `GROUP BY`.
import type { AdminRules } from "../../core/index.ts"
import { createSessions } from "./sessions.ts"

const chart = "-- @chart hbar-stacked x=name y=total_mb"

/** MariaDB has a type of its own for the tables that keep their history. */
const tablesSql = `${chart}
SELECT table_schema AS \`schema\`, table_name AS name,
  round((data_length + index_length) / 1048576, 1) AS total_mb,
  data_length AS data_bytes,
  index_length AS index_bytes,
  data_length + index_length AS total_bytes,
  table_rows AS estimated_rows
FROM information_schema.tables
WHERE table_type IN ('BASE TABLE', 'SYSTEM VERSIONED')
  AND table_schema NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')
ORDER BY total_bytes DESC, \`schema\`, name`

/** `GEN_CLUST_INDEX` holds the rows of a table without a key, and nobody made it. */
const indexesSql = `${chart}
SELECT database_name AS \`schema\`, index_name AS name, table_name AS \`table\`,
  round(stat_value * @@innodb_page_size / 1048576, 1) AS total_mb,
  stat_value * @@innodb_page_size AS total_bytes
FROM mysql.innodb_index_stats
WHERE stat_name = 'size' -- in pages. PRIMARY holds the rows of its table
  AND index_name <> 'GEN_CLUST_INDEX'
  AND database_name NOT IN ('mysql', 'sys')
ORDER BY total_bytes DESC, \`schema\`, \`table\`, name`

/** Those that store nothing, or nearly. MariaDB would open each view of `sys`, and warn of its rights. */
const emptySchemas = "('information_schema', 'performance_schema', 'sys')"

/** The first part gives the databases that have no table. */
const databasesSql = `${chart}
SELECT name,
  round(sum(data_bytes + index_bytes) / 1048576, 1) AS total_mb,
  sum(data_bytes) AS data_bytes,
  sum(index_bytes) AS index_bytes,
  sum(data_bytes + index_bytes) AS total_bytes
FROM (
  SELECT schema_name AS name, 0 AS data_bytes, 0 AS index_bytes
  FROM information_schema.schemata WHERE schema_name NOT IN ${emptySchemas}
  UNION ALL
  SELECT table_schema, coalesce(data_length, 0), coalesce(index_length, 0)
  FROM information_schema.tables WHERE table_schema NOT IN ${emptySchemas}
) AS parts
GROUP BY name, CAST(name AS BINARY)
ORDER BY total_bytes DESC, name`

/** An account that was given nothing has one row, with the privilege `USAGE`. */
const rolesSql = `SELECT grantee AS name,
  sum(privilege_type <> 'USAGE') AS server_privileges,
  max(is_grantable) AS grantable
FROM information_schema.user_privileges
GROUP BY grantee, CAST(grantee AS BINARY)
ORDER BY name`

/**
 * Never `SHOW GRANTS`, where MariaDB writes the hash of the password. Each privilege has a row:
 * `GROUP_CONCAT` cuts what is longer than 1,024 bytes.
 */
const grantsSql = `SELECT grantee, 'server' AS kind, NULL AS \`schema\`, NULL AS name, NULL AS \`column\`,
  privilege_type AS privilege, is_grantable AS grantable
FROM information_schema.user_privileges WHERE privilege_type <> 'USAGE'
UNION ALL
SELECT grantee, 'database', NULL, table_schema, NULL, privilege_type, is_grantable
FROM information_schema.schema_privileges
UNION ALL
SELECT grantee, 'table', table_schema, table_name, NULL, privilege_type, is_grantable
FROM information_schema.table_privileges
UNION ALL
SELECT grantee, 'column', table_schema, table_name, column_name, privilege_type, is_grantable
FROM information_schema.column_privileges
ORDER BY grantee, kind, \`schema\`, name, \`column\`, privilege`

function createAdmin(isMariaDb: boolean): AdminRules {
  return {
    sizes: {
      tables: { sql: tablesSql, missing: "" },
      indexes: { sql: indexesSql, missing: "" },
      databases: { sql: databasesSql, missing: "" },
    },
    roles: { sql: rolesSql, missing: "" },
    grants: { sql: grantsSql, missing: "" },
    sessions: createSessions(isMariaDb),
    withoutSessions: "",
  }
}

/** What the admin screens read from MySQL. */
export const mysqlAdmin: AdminRules = createAdmin(false)

/** The same for MariaDB, which only differs by its sessions. */
export const mariadbAdmin: AdminRules = createAdmin(true)
