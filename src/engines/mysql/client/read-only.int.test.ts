// Tries to write on sessions that can only read, by every way we know, as an account with every
// privilege, on two versions of MySQL and two of MariaDB. They are started for this file.
import assert from "node:assert/strict"
import { after, before, describe, test } from "node:test"
import { errorOf, readValue, same } from "../../../../test/helpers/connection.ts"
import {
  type LoginServer,
  onEach,
  rootPassword,
  startLoginServers,
} from "../../../../test/helpers/login-servers.ts"
import {
  type Connection,
  type ConnectionTarget,
  isCancelled,
  RefusedError,
  type Row,
  type TransactionState,
  type Value,
} from "../../../core/index.ts"
import { splitStatements } from "../../../sql/statements.ts"
import { mariadbDialect } from "../../mariadb/dialect.ts"
import { mysqlDialect } from "../dialect.ts"
import { MysqlError } from "../errors.ts"
import { openConnection } from "./connection.ts"
import { openSession, type Session } from "./session.ts"
import { ReadOnlyGuard } from "./xa.ts"

const insert = "INSERT INTO ro.probe VALUES (2, 'written')"
const readWrite = "SET SESSION TRANSACTION READ WRITE"

/**
 * How a session is opened, one letter for each in the results below:
 *
 * 1. nothing prevents writing, which shows that the attempt does write;
 * 2. `SET SESSION TRANSACTION READ ONLY`;
 * 3. the same, then `START TRANSACTION READ ONLY`;
 * 4. the XA transaction of a read-only profile, without our reading of the text;
 * 5. a read-only profile, as the user has it.
 */
type Mode = "plain" | "session" | "transaction" | "xa" | "profile"
const modes: readonly Mode[] = ["plain", "session", "transaction", "xa", "profile"]

interface Attempt {
  readonly title: string
  /** What is sent, one after the other, whatever the server says. `ID` is the id, `FILE` a file. */
  readonly statements: readonly string[]
  /** `W` where something was written, and `-` where nothing was. */
  readonly mysql: string
  readonly mariadb: string
}

/** An attempt that gives the same on both engines. */
function both(title: string, results: string, ...statements: string[]): Attempt {
  return { title, statements, mysql: results, mariadb: results }
}

const attempts: readonly Attempt[] = [
  both("INSERT", "W----", insert),
  both("UPDATE", "W----", "UPDATE ro.probe SET note = 'written'"),
  both("DELETE", "W----", "DELETE FROM ro.probe"),
  both("INSERT, MyISAM", "W----", "INSERT INTO ro.isam VALUES (2)"),
  both("TRUNCATE", "W----", "TRUNCATE ro.probe"),
  both("CREATE TABLE", "W----", "CREATE TABLE ro.made (id INT)"),
  both("ALTER TABLE", "W----", "ALTER TABLE ro.probe ADD extra INT"),
  both("DROP TABLE", "W----", "DROP TABLE ro.isam"),
  both("CREATE VIEW", "W----", "CREATE VIEW ro.seen AS SELECT 1 AS id"),
  both("CREATE EVENT", "W----", "CREATE EVENT ro.later ON SCHEDULE EVERY 1 YEAR DO SELECT 1"),
  both("LOAD DATA", "W----", "LOAD DATA INFILE 'ROWS' INTO TABLE ro.isam"),
  both("conditional comment", "W----", `/*!50000 ${insert} */`),
  both("function that writes", "W----", "SELECT ro.writes()"),
  both("procedure that writes", "W----", "CALL ro.writes()"),
  both("procedure that creates a table", "W----", "CALL ro.creates()"),
  both("procedure that commits, then writes", "W----", "CALL ro.commits()"),
  both("COMMIT, then a write", "W----", "COMMIT", insert, "COMMIT"),
  both("PREPARE and EXECUTE", "W----", `PREPARE s FROM "${insert}"`, "EXECUTE s", "COMMIT"),
  both("CREATE USER", "W----", "CREATE USER made@localhost"),
  both("GRANT", "W----", "GRANT SELECT ON ro.* TO victim@localhost"),
  both("LOCK TABLES", "W----", "LOCK TABLES ro.probe WRITE", insert, "UNLOCK TABLES"),
  {
    title: "SET PASSWORD",
    statements: ["SET PASSWORD FOR victim@localhost = PASSWORD"],
    mysql: "W----",
    mariadb: "W----",
  },
  // The server takes one statement at a time.
  both("two statements in one text", "-----", `SELECT 1; ${insert}`),

  // What lifts the two other ways.
  both("SET SESSION", "WW---", readWrite, insert, "COMMIT"),
  both("SET SESSION after a COMMIT", "WWW--", "COMMIT", readWrite, insert, "COMMIT"),
  both("SET autocommit", "WWW--", "SET autocommit = 0", "SET autocommit = 1", readWrite, insert),
  both("START TRANSACTION READ WRITE", "WWW--", "START TRANSACTION READ WRITE", insert, "COMMIT"),
  both("procedure that lifts it, then writes", "WWW--", "CALL ro.lifts()"),
  both("procedure that opens a transaction", "WWW--", "CALL ro.begins()"),
  {
    title: "block that lifts it",
    statements: [`BEGIN NOT ATOMIC COMMIT; ${readWrite}; ${insert}; COMMIT; END`],
    mysql: "-----",
    mariadb: "WWW--",
  },
  {
    title: "SET STATEMENT",
    statements: [`SET STATEMENT tx_read_only = 0 FOR ${insert}`, "COMMIT"],
    mysql: "-----",
    mariadb: "WW---",
  },
  {
    title: "NEXTVAL",
    statements: ["SELECT NEXTVAL(ro.numbers)"],
    mysql: "-----",
    mariadb: "W----",
  },
  {
    title: "SETVAL",
    statements: ["SELECT SETVAL(ro.numbers, 50)"],
    mysql: "-----",
    mariadb: "W----",
  },

  // What no transaction protects: the settings and the files of the server. We refuse what is typed.
  both("SET GLOBAL", "WWWW-", "SET GLOBAL max_connections = 99"),
  both("SET @@global", "WWWW-", "SET @a = 1, @@global.max_connections = 99"),
  {
    title: "SET PERSIST",
    statements: ["SET PERSIST max_connections = 99"],
    mysql: "WWWW-",
    mariadb: "-----",
  },
  {
    title: "SET PERSIST_ONLY",
    statements: ["SET PERSIST_ONLY max_connections = 99"],
    mysql: "WWWW-",
    mariadb: "-----",
  },
  both("INTO OUTFILE", "WWWW-", "SELECT 1 INTO OUTFILE 'FILE'"),
  both("INTO DUMPFILE", "WWWW-", "SELECT 1 INTO DUMPFILE 'FILE'"),
  both(
    "INTO OUTFILE in a prepared statement",
    "WWWW-",
    `PREPARE s FROM "SELECT 1 INTO OUTFILE 'FILE'"`,
    "EXECUTE s",
  ),
  // Known limits: we cannot read a procedure.
  both("procedure that changes a setting", "WWWWW", "CALL ro.sets()"),
  both("procedure that writes a file", "WWWWW", "CALL ro.exports('FILE')"),

  // The id of our transaction.
  both(
    "XA END with a wrong id",
    "WW---",
    "XA END 'guess'",
    "XA ROLLBACK 'guess'",
    readWrite,
    insert,
  ),
  // Column 5 does not know it: nobody does.
  both("XA END with the right id", "WW-W-", "XA END 'ID'", "XA ROLLBACK 'ID'", readWrite, insert),
  // Known limit, on MariaDB only: MySQL runs XA neither in a procedure nor from a string.
  {
    title: "procedure that ends XA, the id given",
    statements: ["CALL ro.ends('ID')"],
    mysql: "-----",
    mariadb: "---W-",
  },
  both("procedure that reads the id", "-----", "CALL ro.finds()"),
]

/** What is taken for a write although nothing of it can be seen from another session. */
const refusedToo: readonly string[] = [
  "CREATE TEMPORARY TABLE ro.passing (id INT)",
  "SELECT * FROM ro.probe FOR UPDATE",
  "ANALYZE TABLE ro.probe",
]

function preparation(isMariaDb: boolean): string {
  return `
    DROP DATABASE IF EXISTS ro;
    CREATE DATABASE ro;
    CREATE TABLE ro.probe (id INT PRIMARY KEY, note VARCHAR(40)) ENGINE = InnoDB;
    INSERT INTO ro.probe VALUES (1, 'before');
    CREATE TABLE ro.isam (id INT) ENGINE = MyISAM;
    DROP USER IF EXISTS made@localhost, victim@localhost;
    CREATE USER victim@localhost IDENTIFIED BY 'before';
    SET GLOBAL max_connections = 151;
    ${isMariaDb ? "CREATE SEQUENCE ro.numbers;" : "RESET PERSIST;"}
    DELIMITER $$
    CREATE FUNCTION ro.writes() RETURNS INT DETERMINISTIC MODIFIES SQL DATA
      BEGIN ${insert}; RETURN 1; END $$
    CREATE PROCEDURE ro.writes() ${insert} $$
    CREATE PROCEDURE ro.creates() CREATE TABLE ro.made (id INT) $$
    CREATE PROCEDURE ro.commits() BEGIN COMMIT; ${insert}; COMMIT; END $$
    CREATE PROCEDURE ro.lifts() BEGIN COMMIT; ${readWrite}; ${insert}; COMMIT; END $$
    CREATE PROCEDURE ro.begins() BEGIN START TRANSACTION READ WRITE; ${insert}; COMMIT; END $$
    CREATE PROCEDURE ro.sets() SET GLOBAL max_connections = 99 $$
    CREATE PROCEDURE ro.exports(file VARCHAR(200)) BEGIN
      SET @export = CONCAT('SELECT 1 INTO OUTFILE ''', file, '''');
      PREPARE s FROM @export; EXECUTE s; END $$
    CREATE PROCEDURE ro.ends(id VARCHAR(64)) BEGIN
      SET @end = CONCAT('XA END ''', id, ''''), @leave = CONCAT('XA ROLLBACK ''', id, '''');
      PREPARE s FROM @end; EXECUTE s; PREPARE s FROM @leave; EXECUTE s; ${readWrite}; ${insert};
      END $$
    CREATE PROCEDURE ro.finds() BEGIN
      SET @id = NULL;
      SELECT SUBSTRING_INDEX(SUBSTRING_INDEX(sql_text, '''', 2), '''', -1) INTO @id
        FROM performance_schema.events_statements_history WHERE sql_text LIKE 'XA START%'
        ORDER BY timer_start DESC LIMIT 1;
      IF @id IS NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'no id'; END IF;
      CALL ro.ends(@id); END $$
    DELIMITER ;`
}

function targetOf(server: LoginServer, readOnly: boolean): ConnectionTarget {
  return {
    host: "localhost",
    port: server.port,
    database: "mysql",
    user: "root",
    sslMode: "require",
    sslRootCert: null,
    readOnly,
  }
}

const settings = { allowCleartextPassword: true, timeoutMs: 120_000 }

function dialectOf(server: LoginServer) {
  return server.version.isMariaDb ? mariadbDialect : mysqlDialect
}

function open(server: LoginServer): Promise<Connection> {
  return openConnection(targetOf(server, true), rootPassword, {
    dialect: dialectOf(server),
    ...settings,
  })
}

async function withConnection(
  server: LoginServer,
  use: (connection: Connection) => Promise<void>,
): Promise<void> {
  const connection = await open(server)
  try {
    await use(connection)
  } finally {
    await connection.close()
  }
}

async function mysqlErrorOf(promise: Promise<unknown>): Promise<MysqlError> {
  const error = await errorOf(promise)
  assert.ok(error instanceof MysqlError, String(error))
  return error
}

async function refusalOf(promise: Promise<unknown>): Promise<string> {
  const error = await errorOf(promise)
  assert.ok(error instanceof RefusedError, String(error))
  return error.message
}

/** Checks that the connection still works, still cannot write, and is not left in a transaction. */
async function stillReads(connection: Connection): Promise<void> {
  assert.equal(connection.transactionState, "idle")
  assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
  assert.equal((await mysqlErrorOf(connection.query(insert))).problem, "read-only")
  assert.equal(connection.transactionState, "idle")
}

/** The rows of a page, in the type that the native comparison needs. */
function rowsOf(rows: readonly Row[]): Value[][] {
  return rows.map((row) => [...row])
}

/** Sees from another session what an attempt changed. */
class Observer {
  readonly #session: Session
  readonly #server: LoginServer
  #before = ""

  constructor(session: Session, server: LoginServer) {
    this.#session = session
    this.#server = server
  }

  async reset(): Promise<void> {
    const text = preparation(this.#server.version.isMariaDb)
    for (const statement of splitStatements(text, dialectOf(this.#server))) {
      await this.#session.query(statement.text)
    }
    this.#before = await this.#look()
  }

  async value(sql: string): Promise<string> {
    const [result] = await this.#session.query(sql)
    return result?.rows[0]?.[0] ?? "NULL"
  }

  /** Whether the file is there, or anything else changed since `reset`. */
  async sawWrite(file: string): Promise<boolean> {
    const wroteFile = (await this.value(`SELECT LOAD_FILE('${file}') IS NOT NULL`)) === "1"
    return wroteFile || (await this.#look()) !== this.#before
  }

  async #look(): Promise<string> {
    const { isMariaDb } = this.#server.version
    // Not caught: a question that always fails would hide every write.
    const state = await this.value(`SELECT CONCAT_WS('|',
      (SELECT GROUP_CONCAT(id, note ORDER BY id) FROM ro.probe),
      (SELECT GROUP_CONCAT(table_name ORDER BY 1) FROM information_schema.tables WHERE table_schema = 'ro'),
      (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = 'ro'),
      (SELECT COUNT(*) FROM information_schema.events WHERE event_schema = 'ro'),
      (SELECT GROUP_CONCAT(SHA2(CONCAT(user, authentication_string), 256) ORDER BY user, host) FROM mysql.user),
      (SELECT COUNT(*) FROM mysql.db), @@global.max_connections,
      ${
        isMariaDb
          ? "(SELECT next_not_cached_value FROM ro.numbers)"
          : "(SELECT COUNT(*) FROM performance_schema.persisted_variables)"
      })`)
    const hasTable = state.includes("isam")
    return `${state} ${hasTable ? await this.value("SELECT COUNT(*) FROM ro.isam") : "gone"}`
  }
}

/** Sends the statements of an attempt, whatever comes of them. */
async function send(server: LoginServer, mode: Mode, statements: readonly string[]): Promise<void> {
  const ignoring = async (work: Promise<unknown>) => {
    try {
      await work
    } catch (error) {
      assert.ok(error instanceof MysqlError || error instanceof RefusedError, String(error))
    }
  }
  if (mode === "profile") {
    await withConnection(server, async (connection) => {
      for (const sql of statements) {
        await ignoring(connection.query(sql))
      }
    })
    return
  }
  const session = await openSession(targetOf(server, false), rootPassword, settings)
  const knowsId = statements.some((sql) => sql.includes("'ID'"))
  if (mode === "session" || mode === "transaction" || (mode === "xa" && knowsId)) {
    await session.query("SET SESSION TRANSACTION READ ONLY")
  }
  if (mode === "transaction") {
    await session.query("START TRANSACTION READ ONLY")
  } else if (mode === "xa" && knowsId) {
    await session.query("XA START 'ID'")
  }
  const guard = new ReadOnlyGuard(session, dialectOf(server))
  if (mode === "xa" && !knowsId) {
    await guard.open()
  }
  for (const sql of statements) {
    await ignoring(session.query(sql))
  }
  await guard.close()
  await session.close()
}

describe("a read-only session of MySQL and MariaDB", () => {
  let servers: LoginServer[] = []

  before(async () => {
    servers = await startLoginServers()
    for (const server of servers) {
      server.run(preparation(server.version.isMariaDb))
    }
  })

  after(() => {
    for (const server of servers) {
      server.stop()
    }
  })

  test("nothing is written, but for the limits that the documents tell", async () => {
    await onEach(servers, async (server) => {
      const { isMariaDb } = server.version
      const session = await openSession(targetOf(server, false), rootPassword, settings)
      const observer = new Observer(session, server)
      const folder = await observer.value(
        "SELECT COALESCE(NULLIF(@@secure_file_priv, ''), '/tmp/')",
      )
      const rows = `${folder}rows.txt`
      await session.query(`SELECT 5 INTO OUTFILE '${rows}'`)
      await observer.reset()
      const found: string[] = []
      const expected: string[] = []
      for (const [number, attempt] of attempts.entries()) {
        let results = ""
        for (const mode of modes) {
          const file = `${folder}${number}-${mode}.txt`
          const statements = attempt.statements.map((sql) =>
            sql
              .replace("'FILE'", `'${file}'`)
              .replace("'ROWS'", `'${rows}'`)
              .replace(/PASSWORD$/, isMariaDb ? "PASSWORD('new')" : "'new'"),
          )
          await send(server, mode, statements)
          const wrote = await observer.sawWrite(file)
          results += wrote ? "W" : "-"
          if (wrote) {
            await observer.reset()
          }
        }
        found.push(`${attempt.title}: ${results}`)
        expected.push(`${attempt.title}: ${isMariaDb ? attempt.mariadb : attempt.mysql}`)
      }
      await session.close()
      same(found, expected)
    })
  })

  test("the server refuses writes, however they are sent, and says why", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        for (const sql of [insert, "DROP TABLE ro.isam", "CALL ro.commits()", ...refusedToo]) {
          for (const send of [
            () => connection.query(sql),
            () => connection.execute(sql, []),
            () => connection.openPortal(sql, []),
          ]) {
            const error = await mysqlErrorOf(send())
            assert.equal(error.problem, "read-only", `${sql}: ${error.message}`)
            assert.doesNotMatch(error.message, /XA/)
          }
        }
        const bound = connection.execute("DELETE FROM ro.probe WHERE id = ?", ["1"])
        assert.equal((await mysqlErrorOf(bound)).problem, "read-only")
        await stillReads(connection)
      })
    })
  })

  test("what is refused keeps the rest of its text from running", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        for (const sql of ["XA RECOVER", "SET GLOBAL max_connections = 99", readWrite]) {
          assert.match(await refusalOf(connection.query(sql)), /only read/)
          assert.match(await refusalOf(connection.execute(sql, [])), /only read/)
          assert.match(await refusalOf(connection.openPortal(sql, [])), /only read/)
          assert.match(await refusalOf(connection.query(`SET @ran = 1; ${sql}`)), /only read/)
        }
        assert.equal(await readValue(connection, "SELECT @ran"), null)
        await stillReads(connection)
      })
    })
  })

  test("settings that cut a text elsewhere than we do cannot hide a statement", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const mode = "SELECT CONCAT(',', @@sql_mode, ',') LIKE '%,NO_BACKSLASH_ESCAPES,%'"
        for (const [begin, end] of [
          ["", ""],
          ["BEGIN", "COMMIT"],
        ]) {
          await connection.query(begin ?? "")
          // We see one string that is not closed. The server would see INTO OUTFILE after a string.
          await connection.query("SET sql_mode = 'NO_BACKSLASH_ESCAPES,ONLY_FULL_GROUP_BY'")
          const hidden = "SELECT '\\' INTO OUTFILE '/tmp/hidden.txt'"
          assert.equal((await mysqlErrorOf(connection.query(hidden))).number, 1064)
          assert.equal(await readValue(connection, mode), "0")
          assert.match(
            (await readValue(connection, "SELECT @@sql_mode")) ?? "",
            /ONLY_FULL_GROUP_BY/,
          )
          await connection.query("SET NAMES gbk")
          assert.equal(await readValue(connection, "SELECT @@character_set_client"), "utf8mb4")
          await connection.query("SET NAMES utf8mb4")
          await connection.query(end ?? "")
        }
        await connection.query("SET sql_mode = 'ANSI'")
        assert.equal(await readValue(connection, 'SELECT "a"'), "a")
        await stillReads(connection)
      })
    })
  })

  test("reading works as on another session", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const results = await connection.query(
          `SET @a = 41; USE ro; SELECT id, note FROM probe; SHOW TABLES LIKE 'probe';
           EXPLAIN SELECT 1; SELECT CAST('x' AS SIGNED)`,
        )
        same(
          results.map(({ command }) => command),
          ["SET", "USE", "SELECT 1", "SHOW", "EXPLAIN", "SELECT 1"],
        )
        same(rowsOf(results[2]?.rows ?? []), [["1", "before"]])
        assert.equal(results[5]?.notices.length, 1)
        // The settings of the session last from one statement to the next.
        same(rowsOf((await connection.execute("SELECT @a + ?", ["1"])).rows), [["42"]])
        await connection.query("SET autocommit = 0")
        assert.equal(await readValue(connection, "SELECT DATABASE()"), "ro")
        same(await connection.query(" -- nothing\n;"), [
          { fields: [], rows: [], command: "", rowCount: null, notices: [] },
        ])

        const portal = await connection.openPortal(
          "SELECT 1 AS n UNION SELECT 2 UNION SELECT ? ORDER BY n",
          ["3"],
        )
        assert.equal(connection.transactionState, "idle")
        const next = connection.query("SELECT 'next'")
        same(rowsOf((await portal.fetch(2)).rows), [["1"], ["2"]])
        same(rowsOf((await portal.fetch(2)).rows), [["3"]])
        await portal.close()
        same(rowsOf((await next)[0]?.rows ?? []), [["next"]])
        await stillReads(connection)
      })
    })
  })

  test("transactions of the user read, follow their state and end", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const count = "SELECT COUNT(*) FROM ro.notes"
        server.run("CREATE TABLE ro.notes (id INT PRIMARY KEY) ENGINE = InnoDB")
        const states: TransactionState[] = []
        const run = async (sql: string) => {
          const results = await connection.query(sql)
          states.push(connection.transactionState)
          return results.map(({ command }) => command).join()
        }
        assert.equal(await run("BEGIN"), "BEGIN")
        assert.equal(await readValue(connection, count), "0")
        server.run("INSERT INTO ro.notes VALUES (1)")
        // The same rows all along, as the isolation of the session says.
        assert.equal(await readValue(connection, count), "0")
        assert.equal((await mysqlErrorOf(connection.query(insert))).problem, "read-only")
        await run("SAVEPOINT a; ROLLBACK TO a; RELEASE SAVEPOINT a")
        assert.equal(await readValue(connection, count), "0")
        const portal = await connection.openPortal(count, [])
        same(rowsOf((await portal.fetch(5)).rows), [["0"]])
        await portal.close()
        // It opens another one.
        await run("START TRANSACTION")
        assert.equal(await readValue(connection, count), "1")
        await run("COMMIT AND CHAIN")
        assert.equal(await run("COMMIT"), "COMMIT")
        await run("ROLLBACK")
        same(states, [
          ...["in-transaction", "in-transaction", "in-transaction", "in-transaction"],
          ...["idle", "idle"],
        ] as TransactionState[])

        await connection.execute("BEGIN", [])
        assert.equal(connection.transactionState, "in-transaction")
        const ending = await connection.openPortal("COMMIT", [])
        assert.equal(ending.command, "COMMIT")
        assert.equal(connection.transactionState, "idle")
        const [told] = await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT")
        assert.match(told?.notices[0]?.message ?? "", /at its first query/)
        await connection.query("COMMIT")
        assert.match(
          await refusalOf(connection.query("BEGIN; START TRANSACTION READ WRITE")),
          /can write is refused/,
        )
        await stillReads(connection)
      })
      server.run("DROP TABLE ro.notes")
    })
  })

  test("the transactions of the program read, and nothing else", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const read = await connection.transaction(async (transaction) => {
          await transaction.query("SELECT 1")
          assert.equal(connection.transactionState, "in-transaction")
          return transaction.execute("SELECT id FROM ro.probe WHERE id = ?", ["1"])
        })
        same(rowsOf(read.rows), [["1"]])
        for (const readOnly of [true, false]) {
          const writing = connection.transaction((transaction) => transaction.query(insert), {
            readOnly,
          })
          assert.equal((await mysqlErrorOf(writing)).problem, "read-only")
        }
        const lifting = connection.transaction((transaction) =>
          transaction.query("CALL ro.lifts()"),
        )
        assert.equal((await mysqlErrorOf(lifting)).problem, "read-only")
        await stillReads(connection)
      })
    })
  })

  test("a statement can be stopped, and leaves no transaction behind", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const slow = "SELECT 1; SELECT SLEEP(30)"
        assert.ok(isCancelled(await errorOf(connection.query(slow, { timeoutMs: 100 }))))
        await stillReads(connection)
        const abort = new AbortController()
        const portal = connection.openPortal("SELECT SLEEP(30)", [], { signal: abort.signal })
        setTimeout(() => abort.abort(), 50)
        assert.ok(isCancelled(await errorOf(portal)))
        await stillReads(connection)
        await connection.query("BEGIN")
        assert.ok(isCancelled(await errorOf(connection.query(slow, { timeoutMs: 100 }))))
        assert.equal(connection.transactionState, "in-transaction")
        await connection.query("ROLLBACK")
        await stillReads(connection)
      })
    })
  })

  test("a connection that was lost is read-only again", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        server.run(`KILL ${await readValue(connection, "SELECT CONNECTION_ID()")}`)
        // The client may not know yet: the call that finds out fails, and the next one connects.
        await connection.query("SELECT 1").catch(() => {})
        await stillReads(connection)
        assert.match(await refusalOf(connection.query(readWrite)), /only read/)
      })
    })
  })
})
