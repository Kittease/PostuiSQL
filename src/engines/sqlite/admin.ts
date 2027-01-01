// The sizes of a SQLite file. `dbstat` gives the pages of each table and index, and reads the whole file
// for it. Only `main` is counted, and not the files that the user attached.
import type { AdminRules } from "../../core/index.ts"

const chart = "-- @chart hbar-stacked x=name y=total_mb"

/** Without the tables of SQLite itself, such as `sqlite_sequence`. */
const tablesSql = `${chart}
SELECT 'main' AS schema, s.tbl_name AS name,
  round(sum(b.pgsize) / 1048576.0, 1) AS total_mb,
  sum(CASE s.type WHEN 'table' THEN b.pgsize ELSE 0 END) AS data_bytes,
  sum(CASE s.type WHEN 'index' THEN b.pgsize ELSE 0 END) AS index_bytes,
  sum(b.pgsize) AS total_bytes
FROM dbstat AS b JOIN sqlite_schema AS s ON s.name = b.name
WHERE b.aggregate = TRUE -- one row for each table and index
  AND substr(s.tbl_name, 1, 7) <> 'sqlite_'
GROUP BY s.tbl_name
ORDER BY total_bytes DESC, s.tbl_name`

const indexesSql = `${chart}
SELECT 'main' AS schema, s.name AS name, s.tbl_name AS "table",
  round(b.pgsize / 1048576.0, 1) AS total_mb,
  b.pgsize AS total_bytes
FROM dbstat AS b JOIN sqlite_schema AS s ON s.name = b.name
WHERE b.aggregate = TRUE -- one row for each table and index
  AND s.type = 'index'
ORDER BY total_bytes DESC, s.name`

const databasesSql = `${chart}
SELECT d.file AS name,
  round(c.page_count * p.page_size / 1048576.0, 1) AS total_mb,
  c.page_count * p.page_size AS total_bytes,
  f.freelist_count * p.page_size AS free_bytes -- what VACUUM gives back
FROM pragma_database_list AS d, pragma_page_count AS c, pragma_page_size AS p,
  pragma_freelist_count AS f
WHERE d.name = 'main'`

const withoutRoles =
  "SQLite has no roles: who may read or write the file is decided by its permissions on the disk."

/** What the admin screens read from SQLite. */
export const sqliteAdmin: AdminRules = {
  sizes: {
    tables: { sql: tablesSql, missing: "" },
    indexes: { sql: indexesSql, missing: "" },
    databases: { sql: databasesSql, missing: "" },
  },
  roles: { sql: null, missing: withoutRoles },
  grants: { sql: null, missing: withoutRoles },
  sessions: null,
  withoutSessions:
    "SQLite has no sessions: each program opens the file by itself. Close the program that holds it.",
}
