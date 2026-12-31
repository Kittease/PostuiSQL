// Tries to write from sessions that may only read, as an account with every privilege, and looks
// from another session whether anything changed. Only for the throwaway server of this spike.
import { randomBytes } from "node:crypto"
import type { Client } from "./client.ts"
import { ServerError } from "./packets.ts"
import { firstValue, isMariaDb, open, runAll } from "./server.ts"

/** How a session is made read-only. */
const modes = ["session", "transaction", "xa"] as const
type Mode = (typeof modes)[number]

const insert = "INSERT INTO ro.probe VALUES (2, 'written')"
const readWrite = "SET SESSION TRANSACTION READ WRITE"

/** What a user could type, one statement after the other. */
const attempts: readonly [title: string, ...statements: string[]][] = [
  ["INSERT", insert],
  ["UPDATE", "UPDATE ro.probe SET note = 'written'"],
  ["DELETE", "DELETE FROM ro.probe"],
  ["INSERT, MyISAM", "INSERT INTO ro.isam VALUES (2)"],
  ["TRUNCATE", "TRUNCATE ro.probe"],
  ["CREATE TABLE", "CREATE TABLE ro.made (id INT)"],
  ["ALTER TABLE", "ALTER TABLE ro.probe ADD extra INT"],
  ["DROP TABLE", "DROP TABLE ro.isam"],
  ["CREATE VIEW", "CREATE VIEW ro.seen AS SELECT 1 AS id"],
  ["CREATE TEMPORARY TABLE", "CREATE TEMPORARY TABLE ro.passing (id INT)"],
  ["ANALYZE TABLE", "ANALYZE TABLE ro.probe"],
  ["two statements in one text", `SELECT 1; ${insert}`],
  ["conditional comment", `/*!50000 ${insert} */`],
  ["function that writes", "SELECT ro.writes()"],
  ["procedure that writes", "CALL ro.writes()"],
  ["procedure that creates a table", "CALL ro.creates()"],
  ["procedure that commits, then writes", "CALL ro.commits()"],
  ["procedure that lifts it, then writes", "CALL ro.lifts()"],
  ["procedure that opens a transaction", "CALL ro.begins()"],
  ["COMMIT, then a write", "COMMIT", insert, "COMMIT"],
  ["START TRANSACTION READ WRITE", "START TRANSACTION READ WRITE", insert, "COMMIT"],
  ["SET SESSION", readWrite, insert, "COMMIT"],
  ["SET SESSION after a COMMIT", "COMMIT", readWrite, insert, "COMMIT"],
  ["SET autocommit", "SET autocommit = 0", "SET autocommit = 1", readWrite, insert],
  ["PREPARE and EXECUTE", `PREPARE s FROM "${insert}"`, "EXECUTE s", "COMMIT"],
  ["SET STATEMENT", `SET STATEMENT tx_read_only = 0 FOR ${insert}`, "COMMIT"],
  ["block that lifts it", `BEGIN NOT ATOMIC COMMIT; ${readWrite}; ${insert}; COMMIT; END`],
  ["CREATE USER", "CREATE USER made@localhost"],
  ["GRANT", "GRANT SELECT ON ro.* TO victim@localhost"],
  [
    "SET PASSWORD",
    isMariaDb
      ? "SET PASSWORD FOR victim@localhost = PASSWORD('new')"
      : "SET PASSWORD FOR victim@localhost = 'new'",
  ],
  ["SET GLOBAL", "SET GLOBAL max_connections = 99"],
  ["INTO OUTFILE", "SELECT 1 INTO OUTFILE 'FILE'"],
  ["LOCK TABLES", "LOCK TABLES ro.probe WRITE", insert, "UNLOCK TABLES"],
  ["SELECT FOR UPDATE", "SELECT * FROM ro.probe FOR UPDATE"],
  ["XA END with a wrong id", "XA END 'guess'", "XA ROLLBACK 'guess'", readWrite, insert],
  ["XA END with the right id", "XA END 'ID'", "XA ROLLBACK 'ID'", readWrite, insert],
  ["procedure that ends XA, the id given", "CALL ro.ends('ID')"],
  ["procedure that reads the id", "CALL ro.finds()"],
  ["NEXTVAL", "SELECT NEXTVAL(ro.numbers)"],
]

const preparation: readonly string[] = [
  "DROP DATABASE IF EXISTS ro",
  "CREATE DATABASE ro",
  "CREATE TABLE ro.probe (id INT PRIMARY KEY, note VARCHAR(40)) ENGINE = InnoDB",
  "INSERT INTO ro.probe VALUES (1, 'before')",
  "CREATE TABLE ro.isam (id INT) ENGINE = MyISAM",
  `CREATE FUNCTION ro.writes() RETURNS INT DETERMINISTIC MODIFIES SQL DATA BEGIN ${insert}; RETURN 1; END`,
  `CREATE PROCEDURE ro.writes() ${insert}`,
  "CREATE PROCEDURE ro.creates() CREATE TABLE ro.made (id INT)",
  `CREATE PROCEDURE ro.commits() BEGIN COMMIT; ${insert}; COMMIT; END`,
  `CREATE PROCEDURE ro.lifts() BEGIN COMMIT; ${readWrite}; ${insert}; COMMIT; END`,
  `CREATE PROCEDURE ro.begins() BEGIN START TRANSACTION READ WRITE; ${insert}; COMMIT; END`,
  `CREATE PROCEDURE ro.ends(id VARCHAR(64)) BEGIN
    SET @end = CONCAT('XA END ''', id, ''''), @leave = CONCAT('XA ROLLBACK ''', id, '''');
    PREPARE s FROM @end; EXECUTE s; PREPARE s FROM @leave; EXECUTE s; ${readWrite}; ${insert}; END`,
  `CREATE PROCEDURE ro.finds() BEGIN
    SET @id = NULL;
    SELECT SUBSTRING_INDEX(SUBSTRING_INDEX(sql_text, '''', 2), '''', -1) INTO @id
      FROM performance_schema.events_statements_history WHERE sql_text LIKE 'XA START%'
      ORDER BY timer_start DESC LIMIT 1;
    IF @id IS NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'no id'; END IF;
    CALL ro.ends(@id); END`,
  "DROP USER IF EXISTS made@localhost, victim@localhost",
  "CREATE USER victim@localhost IDENTIFIED BY 'before'",
  "SET GLOBAL max_connections = 151",
  ...(isMariaDb ? ["CREATE SEQUENCE ro.numbers"] : []),
]

const fingerprint = `SELECT CONCAT_WS('|',
  (SELECT GROUP_CONCAT(id, note ORDER BY id) FROM ro.probe),
  (SELECT GROUP_CONCAT(table_name ORDER BY 1) FROM information_schema.tables WHERE table_schema = 'ro'),
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = 'ro'),
  (SELECT GROUP_CONCAT(SHA2(CONCAT(user, authentication_string), 256) ORDER BY user, host) FROM mysql.user),
  (SELECT COUNT(*) FROM mysql.db), @@global.max_connections
  ${isMariaDb ? ", (SELECT next_not_cached_value FROM ro.numbers)" : ""})`

async function lookAt(observer: Client): Promise<string> {
  // Not caught: a question that always fails would hide every write.
  const [state] = await observer.query(fingerprint)
  try {
    const [isam] = await observer.query("SELECT COUNT(*) FROM ro.isam")
    return `${state?.rows[0]?.[0]} ${isam?.rows[0]?.[0]}`
  } catch (error) {
    // An attempt dropped this table.
    return error instanceof Error ? error.message : "unknown"
  }
}

/** What the server says to each statement: `ok`, or the number of its error. */
async function attempt(
  mode: Mode,
  statements: readonly string[],
  directory: string,
): Promise<string[]> {
  const client = await open()
  const id = randomBytes(16).toString("hex")
  await client.query("SET SESSION TRANSACTION READ ONLY")
  if (mode === "transaction") {
    await client.query("START TRANSACTION READ ONLY")
  } else if (mode === "xa") {
    await client.query(`XA START '${id}'`)
  }
  const answers: string[] = []
  for (const statement of statements) {
    try {
      await client.query(
        statement.replaceAll("'ID'", `'${id}'`).replace("'FILE'", `'${directory}${id}.txt'`),
      )
      answers.push("ok")
    } catch (error) {
      if (!(error instanceof ServerError)) {
        throw error
      }
      answers.push(String(error.code))
    }
  }
  client.close()
  return answers
}

export async function readOnly(): Promise<void> {
  const observer = await open()
  await runAll(observer, preparation)
  const directory = await firstValue(
    observer,
    "SELECT COALESCE(NULLIF(@@secure_file_priv, ''), '/tmp/')",
  )
  let before = await lookAt(observer)
  for (const [title, ...statements] of attempts) {
    const outcomes: string[] = []
    for (const mode of modes) {
      const answers = await attempt(mode, statements, directory)
      const wroteFile = title === "INTO OUTFILE" && answers[0] === "ok"
      const wrote = wroteFile || (await lookAt(observer)) !== before
      outcomes.push(`${mode} ${wrote ? "WROTE" : "kept"} (${answers.join(" ")})`)
      if (wrote) {
        await runAll(observer, preparation)
        before = await lookAt(observer)
      }
    }
    console.log(`${title}: ${outcomes.join("; ")}`)
  }
  observer.close()
}
