// Asks both servers the same questions, for what the rest of PostuiSQL needs from an engine.
import { open, report, runAll } from "./server.ts"

const questions: readonly [title: string, sql: string][] = [
  ["version", "SELECT VERSION()"],
  ["version comment", "SELECT @@version_comment"],
  [
    "schemas",
    "SELECT GROUP_CONCAT(schema_name ORDER BY schema_name) FROM information_schema.schemata",
  ],
  ["names in lower case", "SELECT @@lower_case_table_names"],
  ["sql_mode", "SELECT @@sql_mode"],
  ["isolation", "SELECT @@transaction_isolation"],
  ["read-only variable, new name", "SELECT @@session.transaction_read_only"],
  ["read-only variable, old name", "SELECT @@session.tx_read_only"],
  [
    "limit of time",
    "SHOW VARIABLES WHERE Variable_name IN ('max_execution_time', 'max_statement_time')",
  ],
  ["INSERT RETURNING", "INSERT INTO item (name) VALUES ('new') RETURNING id, name"],
  ["DELETE RETURNING", "DELETE FROM item WHERE name = 'new' RETURNING id"],
  ["UPDATE RETURNING", "UPDATE item SET name = 'b' WHERE id = 1 RETURNING id"],
  ["DEFAULT VALUES", "INSERT INTO item () VALUES ()"],
  [
    "type of a JSON column",
    "SELECT column_type FROM information_schema.columns WHERE table_schema = 'diff' AND column_name = 'data'",
  ],
  [
    "checks",
    "SELECT GROUP_CONCAT(check_clause) FROM information_schema.check_constraints WHERE constraint_schema = 'diff'",
  ],
  [
    "default of a text",
    "SELECT column_default FROM information_schema.columns WHERE table_schema = 'diff' AND column_name = 'state'",
  ],
  [
    "default of a time",
    "SELECT column_default, extra FROM information_schema.columns WHERE table_schema = 'diff' AND column_name = 'made'",
  ],
  [
    "generated column",
    "SELECT extra, generation_expression FROM information_schema.columns WHERE table_schema = 'diff' AND column_name = 'double_id'",
  ],
  ["JSON ->>", "SELECT data->>'$.a' FROM item WHERE id = 1"],
  ["JSON_VALUE", "SELECT JSON_VALUE(data, '$.a') FROM item WHERE id = 1"],
  ["EXPLAIN", "EXPLAIN SELECT * FROM item WHERE id = 1"],
  ["EXPLAIN FORMAT=JSON", "EXPLAIN FORMAT=JSON SELECT * FROM item WHERE name = 'a' ORDER BY state"],
  ["EXPLAIN FORMAT=TREE", "EXPLAIN FORMAT=TREE SELECT * FROM item WHERE name = 'a' ORDER BY state"],
  ["EXPLAIN ANALYZE", "EXPLAIN ANALYZE SELECT * FROM item WHERE name = 'a' ORDER BY state"],
  [
    "EXPLAIN ANALYZE FORMAT=JSON",
    "EXPLAIN ANALYZE FORMAT=JSON SELECT * FROM item WHERE name = 'a'",
  ],
  ["ANALYZE FORMAT=JSON", "ANALYZE FORMAT=JSON SELECT * FROM item WHERE name = 'a' ORDER BY state"],
  ["EXPLAIN FORMAT=JSON UPDATE", "EXPLAIN FORMAT=JSON UPDATE item SET name = 'z' WHERE id = 1"],
  ["quoted with double quotes", 'SELECT "item"'],
  ["|| ", "SELECT 'a' || 'b'"],
  ["EXCEPT", "SELECT 1 EXCEPT SELECT 2"],
  ["FULL JOIN", "SELECT * FROM item a FULL JOIN item b ON a.id = b.id"],
  ["LATERAL", "SELECT * FROM item, LATERAL (SELECT item.id + 1) AS l LIMIT 1"],
  ["CAST AS JSON", `SELECT CAST('{"a": 1}' AS JSON)`],
  ["VALUES", "VALUES ROW(1, 2)"],
  ["VALUES without ROW", "VALUES (1, 2)"],
  ["TABLE", "TABLE item"],
  ["sequence", "CREATE SEQUENCE numbers"],
  ["UUID type", "CREATE TABLE ids (id UUID)"],
  ["vector type", "CREATE TABLE vectors (v VECTOR(3))"],
  ["SHOW CREATE TABLE", "SHOW CREATE TABLE item"],
  ["conditional comment, MySQL", "SELECT 1 /*!80000 + 1 */"],
  ["conditional comment, MariaDB", "SELECT 1 /*M! + 1 */"],
  ["compound statement outside of a procedure", "BEGIN NOT ATOMIC SELECT 1; END"],
  ["SHOW GRANTS", "SHOW GRANTS"],
]

export async function differences(): Promise<void> {
  const client = await open()
  await runAll(client, [
    "DROP DATABASE IF EXISTS diff",
    "CREATE DATABASE diff CHARACTER SET utf8mb4",
    "USE diff",
    `CREATE TABLE item (
      id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(20), state VARCHAR(9) DEFAULT 'open',
      made DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, data JSON,
      double_id INT AS (length(name) * 2) STORED, CHECK (name <> 'bad'))`,
    `INSERT INTO item (name, data) VALUES ('a', '{"a": "x"}'), ('b', NULL)`,
  ])
  for (const [title, sql] of questions) {
    await report(title, async () => {
      const [result] = await client.query(sql)
      const rows = result?.rows.map((row) => row.join(" | ")) ?? []
      return rows.length === 0
        ? "accepted"
        : rows.join(" // ").replaceAll(/\s+/g, " ").slice(0, 900)
    })
  }
  client.close()
}
