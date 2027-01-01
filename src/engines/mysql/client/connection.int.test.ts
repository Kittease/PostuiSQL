// What `Connection` of `src/core` promises, on two versions of MySQL and two of MariaDB. They are
// started for this file, and removed after it.
import assert from "node:assert/strict"
import { connect as dial } from "node:net"
import { after, before, describe, test } from "node:test"
import { connectionErrorOf, errorOf, readValue, same } from "../../../../test/helpers/connection.ts"
import {
  type LoginServer,
  onEach,
  rootPassword,
  startLoginServers,
} from "../../../../test/helpers/login-servers.ts"
import { certificate, listen } from "../../../../test/helpers/servers.ts"
import { timeLimit } from "../../../../test/helpers/speed.ts"
import {
  type Connection,
  type ConnectionTarget,
  isCancelled,
  type Notice,
  type Portal,
  RefusedError,
  type Row,
  type SslMode,
  type Transaction,
  type Value,
} from "../../../core/index.ts"
import { mariadbDialect } from "../../mariadb/dialect.ts"
import { mysqlDialect } from "../dialect.ts"
import { MysqlError } from "../errors.ts"
import { openConnection } from "./connection.ts"
import { columnNumber, tableNumber } from "./origins.ts"

/** What to change of a connection: `root`, encrypted, without a check of the certificate. */
interface Changes {
  readonly port?: number
  readonly sslMode?: SslMode
  readonly sslRootCert?: string | null
  readonly statementTimeoutMs?: number
  readonly applicationName?: string
}

function open(server: LoginServer, changes: Changes = {}): Promise<Connection> {
  const target: ConnectionTarget = {
    host: "localhost",
    port: changes.port ?? server.port,
    database: "shop",
    user: "root",
    sslMode: changes.sslMode ?? "require",
    sslRootCert: changes.sslRootCert ?? null,
    readOnly: false,
  }
  return openConnection(target, rootPassword, {
    dialect: server.version.isMariaDb ? mariadbDialect : mysqlDialect,
    allowCleartextPassword: true,
    timeoutMs: 120_000,
    statementTimeoutMs: changes.statementTimeoutMs,
    applicationName: changes.applicationName,
  })
}

async function withConnection(
  server: LoginServer,
  use: (connection: Connection) => Promise<void>,
  changes: Changes = {},
): Promise<void> {
  const connection = await open(server, changes)
  try {
    await use(connection)
  } finally {
    await connection.close()
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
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

async function cancelledBy(promise: Promise<unknown>): Promise<void> {
  const error = await errorOf(promise)
  assert.ok(isCancelled(error), String(error))
}

async function assertUsable(connection: Connection): Promise<void> {
  assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
}

/** Checks that `run` is far from the 30 seconds of the statement that it stops. */
async function isQuick(run: () => Promise<void>): Promise<void> {
  const started = Date.now()
  await run()
  const elapsed = Date.now() - started
  assert.ok(elapsed < timeLimit(2000), `${elapsed} ms`)
}

/** A way to a server that tells when a client has seen that the server left. */
interface Relay {
  readonly port: number
  /** Settles when the client that came last has closed its side. */
  lastLeft(): Promise<void>
}

async function relayTo(server: LoginServer): Promise<Relay> {
  let left = Promise.resolve()
  const port = await listen((socket) => {
    left = new Promise((resolve) => {
      socket.on("close", () => resolve())
    })
    const upstream = dial(server.port, "127.0.0.1")
    upstream.on("error", () => {})
    // Not destroyed: the socket then closes once the client has answered by closing its own.
    upstream.on("close", () => socket.end())
    socket.on("close", () => upstream.destroy())
    socket.pipe(upstream)
    upstream.on("data", (chunk: Buffer) => {
      socket.write(chunk)
    })
  })
  return { port, lastLeft: () => left }
}

/** Ends the session of a connection on the server, and waits until the connection knows. */
async function kill(id: string, observer: Connection, relay: Relay): Promise<void> {
  const left = relay.lastLeft()
  await observer.query(`KILL ${id}`)
  await left
}

async function idOf(connection: Connection): Promise<string> {
  return (await readValue(connection, "SELECT CONNECTION_ID()")) ?? ""
}

/** The rows of a page, in the type that the native comparison needs. */
function rowsOf(rows: readonly Row[]): Value[][] {
  return rows.map((row) => [...row])
}

describe("a connection to MySQL and MariaDB", () => {
  let servers: LoginServer[] = []

  before(async () => {
    servers = await startLoginServers()
    for (const server of servers) {
      server.run(`
        CREATE DATABASE shop;
        USE shop;
        CREATE TABLE digits (d INT PRIMARY KEY);
        INSERT INTO digits VALUES (0), (1), (2), (3), (4), (5), (6), (7), (8), (9);
        CREATE TABLE events (id INT PRIMARY KEY, name VARCHAR(40));
        INSERT INTO events
          SELECT 1 + a.d + 10 * b.d + 100 * c.d + 1000 * e.d + 10000 * f.d, CONCAT('event ', a.d)
          FROM digits a, digits b, digits c, digits e, digits f;
        CREATE TABLE notes (id INT PRIMARY KEY, text VARCHAR(40));
        DELIMITER $$
        CREATE PROCEDURE two_results() BEGIN SELECT 1 AS a; SELECT 2 AS b UNION SELECT 3; END $$
        CREATE PROCEDURE add_note(n INT) BEGIN INSERT INTO notes VALUES (n, 'added'); END $$
        CREATE PROCEDURE ends_all() BEGIN COMMIT; END $$
        DELIMITER ;`)
    }
  })

  after(() => {
    for (const server of servers) {
      server.stop()
    }
  })

  test("each statement of a text gives one result", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const results = await connection.query(`
          CREATE TEMPORARY TABLE made (id INT PRIMARY KEY, label VARCHAR(20)); -- a comment; here
          INSERT INTO made VALUES (1, 'a;b'), (2, NULL);
          UPDATE made SET label = 'a;b';
          REPLACE INTO made VALUES (1, 'c');
          SELECT id, label, id + 1 AS more FROM made ORDER BY id;
          CALL two_results();
          SET @a = 1;
          DELETE FROM made`)
        same(
          results.map(({ command, rowCount }) => `${command}, ${rowCount}`),
          [
            "CREATE TABLE, null",
            "INSERT 2, 2",
            // The rows that were found, one of which had this value already.
            "UPDATE 2, 2",
            "REPLACE 2, 2",
            "SELECT 2, 2",
            "CALL, 1",
            "SET, null",
            "DELETE 2, 2",
          ],
        )
        const selected = results[4]
        same(rowsOf(selected?.rows ?? []), [
          ["1", "c", "2"],
          ["2", "a;b", "3"],
        ])
        same(
          results[5]?.notices.map(({ message }) => message),
          ["The statement gave 2 results, and only the first one is shown."],
        )
        const orders = await connection.query(
          "SELECT id, name AS label, id + 1 FROM events LIMIT 1",
        )
        same(orders[0]?.fields.map(({ tableOid }) => tableOid) ?? [], [
          tableNumber("shop", "events"),
          tableNumber("shop", "events"),
          0,
        ])
        same(
          orders[0]?.fields.map(({ name, columnNumber: number }) => `${name} ${number}`),
          [
            `id ${columnNumber("shop", "events", "id")}`,
            `label ${columnNumber("shop", "events", "name")}`,
            "id + 1 0",
          ],
        )
        same((await connection.query(" -- nothing")).length, 1)
        assert.equal((await connection.query(""))[0]?.command, "")
      })
    })
  })

  test("the first error stops the rest, and the connection goes on", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const error = await mysqlErrorOf(connection.query("SET @a = 1; SELECT nope; SET @a = 2"))
        same([error.code, error.problem], ["1054", "other"])
        assert.equal(await readValue(connection, "SELECT @a"), "1")
      })
    })
  })

  test("values are bound, and refused when they cannot be right", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const typed = "'; DROP TABLE events; -- \\ é 🐬 \0 ?"
        const echo = await connection.execute("SELECT ? AS a, ? AS b, ? AS c", [typed, null, ""])
        same(rowsOf(echo.rows), [[typed, null, ""]])
        const found = await connection.execute(
          "SELECT name FROM events WHERE id = ? AND name LIKE ? LIMIT ?",
          ["12", "event%", "5"],
        )
        same(rowsOf(found.rows), [["event 1"]])
        assert.equal(found.command, "SELECT 1")
        const long = "x".repeat(17_000_000)
        const { rows } = await connection.execute("SELECT LENGTH(?)", [long])
        same(rowsOf(rows), [["17000000"]])
        // A `?` in a string is no parameter, even in what cannot be prepared.
        same(rowsOf((await connection.execute("SELECT '?'", [])).rows), [["?"]])
        await connection.execute("CREATE PROCEDURE marked() SELECT '?'", [])
        await connection.execute("DROP PROCEDURE marked", [])

        const refusals: [sql: string, values: Value[], message: RegExp][] = [
          ["SELECT ?", [], /needs 1 value, not 0\./],
          ["SELECT 1", ["1"], /needs 0 values, not 1\./],
          ["SELECT 1; SELECT 2", [], /has 2 statements, and only one can run here/],
        ]
        for (const [sql, values, message] of refusals) {
          assert.match(await refusalOf(connection.execute(sql, values)), message)
          assert.match(await refusalOf(connection.openPortal(sql, values)), message)
        }
        const change = connection.execute("UPDATE events SET name = 'x' WHERE id = ?", ["abc"])
        if (server.version.isMariaDb) {
          // It does not tell the types of the parameters, and reads this one as 0.
          assert.equal((await change).command, "UPDATE 0")
        } else {
          assert.match(await refusalOf(change), /^\$1: "abc" is not a valid integer\./)
        }
        assert.equal(
          await readValue(connection, "SELECT COUNT(*) FROM events WHERE name = 'x'"),
          "0",
        )
      })
    })
  })

  test("a value has one text, whether the server writes it or sends its bytes", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        await connection.query(`CREATE TEMPORARY TABLE kinds (
          a TINYINT, b SMALLINT UNSIGNED, c MEDIUMINT, d INT UNSIGNED, e BIGINT, f BIGINT UNSIGNED,
          g DECIMAL(20, 5), h DOUBLE, i DATE, j DATETIME(3), k TIME(2), l TIME, m YEAR, n BIT(10),
          o VARBINARY(10), p BLOB, q TEXT, r ENUM('x', 'y'), s JSON, t DATETIME)`)
        await connection.query(`INSERT INTO kinds VALUES
          (-128, 65535, -8388608, 4294967295, -9223372036854775808, 18446744073709551615,
           -12345.67, 0.1, '2026-12-31', '2026-12-31 10:20:30.456', '-100:20:30.5', '00:00:00',
           2026, b'101', X'00ff', '', 'é 🐬', 'y', '{"a": 1}', '2026-12-31'),
          (NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
           NULL, NULL, NULL, NULL, NULL)`)
        const first: Value[] = [
          ...["-128", "65535", "-8388608", "4294967295", "-9223372036854775808"],
          ...["18446744073709551615", "-12345.67000", "0.1", "2026-12-31"],
          ...["2026-12-31 10:20:30.456", "-100:20:30.50", "00:00:00", "2026", "0000000101"],
          ...["\\x00ff", "\\x", "é 🐬", "y", '{"a": 1}', "2026-12-31 00:00:00"],
        ]
        const expected: Value[][] = [first, first.map((): Value => null)]
        const sql = "SELECT * FROM kinds"
        const written = await connection.query(sql)
        same(rowsOf(written[0]?.rows ?? []), expected)
        const bytes = await connection.execute(`${sql} WHERE 1 = ?`, ["1"])
        same(rowsOf(bytes.rows), expected)
        same(bytes.fields, written[0]?.fields ?? [])
      })
    })
  })

  test("the server is heard beside the results", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const told = (notices: readonly Notice[]) =>
          notices.map(({ severity, code }) => `${severity} ${code}`)
        const [plain] = await connection.query("SELECT CAST('x1' AS SIGNED)")
        same(told(plain?.notices ?? []), ["WARNING 1292"])
        assert.match(plain?.notices[0]?.message ?? "", /Truncated incorrect INTEGER value: 'x1'/)
        const bound = await connection.execute("SELECT CAST(CONCAT(?) AS SIGNED)", ["x1"])
        same(told(bound.notices), ["WARNING 1292"])
        const heard: Notice[] = []
        const portal = await connection.openPortal("SELECT CAST('x1' AS SIGNED)", [], {
          onNotice: (notice) => {
            heard.push(notice)
          },
        })
        same(rowsOf((await portal.fetch(10)).rows), [["0"]])
        await portal.close()
        same(told(heard), ["WARNING 1292"])
        const [dropped] = await connection.query("DROP TABLE IF EXISTS missing")
        same(told(dropped?.notices ?? []), ["NOTICE 1051"])
      })
    })
  })

  test("a session reads SQL as its dialect does, whatever the modes of the server", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const mode = await readValue(connection, "SELECT @@GLOBAL.sql_mode")
        await connection.query(
          "SET GLOBAL sql_mode = 'ANSI,NO_BACKSLASH_ESCAPES,STRICT_ALL_TABLES'",
        )
        try {
          await withConnection(server, async (other) => {
            assert.equal(await readValue(other, `SELECT "it\\'s"`), "it's")
            const kept = (await readValue(other, "SELECT @@sql_mode")) ?? ""
            assert.ok(kept.split(",").includes("STRICT_ALL_TABLES"), kept)
            // With another way to compare text than the column, this is an error.
            await other.query("SET @name = 'event 1'")
            assert.equal(
              await readValue(other, "SELECT COUNT(*) FROM events WHERE name = @name"),
              "10000",
            )
          })
        } finally {
          await connection.execute("SET GLOBAL sql_mode = ?", [mode ?? ""])
        }
      })
    })
  })

  test("a statement is cancelled by a call, a signal or a limit, and the next one runs", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const slow = [
          "SELECT SLEEP(30)",
          "SELECT SLEEP(30) FROM digits",
          "DO SLEEP(30)",
          "SELECT COUNT(*) FROM events a, events b, events c WHERE a.id + b.id + c.id = 0",
        ]
        for (const sql of slow) {
          await isQuick(async () => {
            const running = cancelledBy(connection.query(sql))
            await pause(100)
            await connection.cancel()
            await running
          })
          await assertUsable(connection)
        }
        await isQuick(async () => {
          const abort = new AbortController()
          const running = cancelledBy(
            connection.execute("SELECT SLEEP(?)", ["30"], { signal: abort.signal }),
          )
          const next = readValue(connection, "SELECT 'next'")
          await pause(100)
          abort.abort()
          await running
          assert.equal(await next, "next")
        })
        await isQuick(async () => {
          const error = await errorOf(connection.query("SELECT SLEEP(30)", { timeoutMs: 200 }))
          assert.ok(isCancelled(error))
          assert.match(String(error), /time limit of 200 ms/)
        })
        // Those after it do not run, even when the server answers as if nothing happened.
        await connection.query("SET @after = 'no'")
        const several = connection.query("SELECT SLEEP(30); SET @after = 'yes'", { timeoutMs: 200 })
        await cancelledBy(several)
        assert.equal(await readValue(connection, "SELECT @after"), "no")
        // Nothing runs any more.
        await connection.cancel()
        await assertUsable(connection)
      })
    })
  })

  test("a write that is cancelled is told as it ended", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const insert = "INSERT INTO notes SELECT 100 + SLEEP(30), 'late'"
        let isDone = true
        try {
          await connection.query(insert, { timeoutMs: 200 })
        } catch (error) {
          assert.ok(isCancelled(error), String(error))
          isDone = false
        }
        // MySQL ends the sleep, then writes the row.
        assert.equal(isDone, !server.version.isMariaDb)
        const count = await readValue(connection, "SELECT COUNT(*) FROM notes")
        assert.equal(count, isDone ? "1" : "0")
        await connection.query("DELETE FROM notes")
      })
    })
  })

  test("a signal at any moment never stops the next statement", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        for (let turn = 0; turn < 15; turn++) {
          const abort = new AbortController()
          // Ends at about the time the request to stop arrives.
          const first = connection.query(`SELECT SLEEP(${turn / 300})`, { signal: abort.signal })
          const ended = first.then(
            () => true,
            (error: unknown) => isCancelled(error),
          )
          const second = connection.query("SELECT SLEEP(0.01), 'second'")
          abort.abort()
          const [endedWell, results] = await Promise.all([ended, second])
          assert.ok(endedWell)
          same(rowsOf(results[0]?.rows ?? []), [["0", "second"]])
        }
      })
    })
  })

  test("a statement is cancelled whatever the encryption of the connection", async () => {
    await onEach(servers, async (server) => {
      for (const changes of [
        { sslMode: "disable" },
        { sslMode: "prefer" },
        { sslMode: "verify-full", sslRootCert: certificate("ca") },
      ] satisfies Changes[]) {
        await withConnection(
          server,
          async (connection) => {
            assert.equal(connection.server.encrypted, changes.sslMode !== "disable")
            await isQuick(() =>
              cancelledBy(connection.query("SELECT SLEEP(30)", { timeoutMs: 100 })),
            )
            await assertUsable(connection)
          },
          changes,
        )
      }
    })
  })

  test("nothing is stopped on another server that answers at the same address", async () => {
    const [first, second] = servers
    assert.ok(first !== undefined && second !== undefined)
    let clients = 0
    const port = await listen((socket) => {
      clients += 1
      const server = dial(clients === 1 ? first.port : second.port, "127.0.0.1")
      server.on("error", () => {})
      server.on("close", () => socket.destroy())
      socket.on("close", () => server.destroy())
      socket.pipe(server)
      server.pipe(socket)
    })
    await withConnection(
      first,
      async (connection) => {
        const error = await connectionErrorOf(
          connection.query("SELECT SLEEP(3)", { timeoutMs: 100 }),
        )
        assert.match(error.message, /could not be cancelled and may still be running/)
        assert.match(error.message, /Another server answered/)
        // Waits for the end of the statement that could not be stopped.
        await assertUsable(connection)
      },
      { port },
    )
  })

  test("the server has a limit of its own", async () => {
    await onEach(servers, async (server) => {
      await withConnection(
        server,
        async (connection) => {
          const error = await errorOf(
            connection.query("SELECT COUNT(*) FROM events a, events b WHERE a.id + b.id = 0"),
          )
          assert.ok(isCancelled(error), String(error))
          assert.ok(error instanceof MysqlError, String(error))
          await assertUsable(connection)
        },
        { statementTimeoutMs: 300 },
      )
    })
  })

  test("rows are read in pages, which wait on the server", async () => {
    await onEach(servers, async (server) => {
      const received: number[] = [0]
      const port = await listen((socket) => {
        const upstream = dial(server.port, "127.0.0.1")
        upstream.on("error", () => {})
        upstream.on("close", () => socket.destroy())
        socket.on("close", () => upstream.destroy())
        socket.pipe(upstream)
        upstream.on("data", (chunk: Buffer) => {
          received[0] = (received[0] ?? 0) + chunk.length
          socket.write(chunk)
        })
      })
      await withConnection(
        server,
        async (connection) => {
          const portal = await connection.openPortal("SELECT * FROM events ORDER BY id", [])
          same(
            portal.fields.map(({ name }) => name),
            ["id", "name"],
          )
          const atStart = received[0] ?? 0
          const page = await portal.fetch(500)
          same([page.rows.length, page.done], [500, false])
          // 500 rows of less than 40 bytes, and not the 100,000.
          assert.ok((received[0] ?? 0) - atStart < 40_000, `${received[0]} bytes`)
          assert.equal(portal.command, null)
          let count = page.rows.length
          let last = page.rows.at(-1)?.[0]
          for (let done = false; !done; ) {
            const next = await portal.fetch(20_000)
            count += next.rows.length
            last = next.rows.at(-1)?.[0] ?? last
            done = next.done
          }
          same([count, last], [100_000, "100000"])
          assert.equal(portal.command, "SELECT 100000")
          same(await portal.fetch(1), { rows: [], done: true })
          await portal.close()
          await assertUsable(connection)
        },
        { port, sslMode: "disable" },
      )
    })
  })

  test("a portal takes values, keeps its turn, and is freed when it is closed", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const sql = "SELECT d FROM digits WHERE d < ? ORDER BY d"
        for (const finish of [
          (portal: Portal) => portal.close(),
          async (portal: Portal) => {
            same((await portal.fetch(100)).done, true)
          },
        ]) {
          const portal = await connection.openPortal(sql, ["5"])
          let isAnswered = false
          const other = connection.query("SELECT 1").then(() => {
            isAnswered = true
          })
          same(rowsOf((await portal.fetch(2)).rows), [["0"], ["1"]])
          await pause(30)
          assert.equal(isAnswered, false)
          await finish(portal)
          await other
          await portal.close()
          same(await portal.fetch(1), { rows: [], done: true })
        }
        const prepared = "SHOW SESSION STATUS LIKE 'Com_stmt_close'"
        assert.ok(Number((await connection.query(prepared))[0]?.rows[0]?.[1]) >= 2)

        const portal = await connection.openPortal(sql, ["3"])
        for (const limit of [0, -1, 1.5]) {
          assert.match(await refusalOf(portal.fetch(limit)), /A page cannot have/)
        }
        // Two calls at once are answered in order.
        const [first, second] = [portal.fetch(1), portal.fetch(1)]
        same(rowsOf((await second).rows), [["1"]])
        same(rowsOf((await first).rows), [["0"]])
        await portal.close()
        assert.equal(portal.command, null)
      })
    })
  })

  test("a portal of what gives no cursor works the same", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const pagesOf = async (sql: string) => {
          const portal = await connection.openPortal(sql, [])
          const sizes: number[] = []
          for (let done = false; !done; ) {
            const page = await portal.fetch(2)
            sizes.push(page.rows.length)
            done = page.done
          }
          await assertUsable(connection)
          return `${portal.command}: ${sizes.join(" ")}`
        }
        assert.equal(await pagesOf("SHOW TABLES"), "SHOW: 2 1")
        assert.equal(await pagesOf("CALL two_results()"), "CALL: 1")
        assert.equal(await pagesOf("SELECT d FROM digits WHERE d > 9"), "SELECT 0: 0")
        assert.equal(await pagesOf("SELECT d FROM digits WHERE d < 2 FOR UPDATE"), "SELECT 2: 2 0")
        if (server.version.isMariaDb) {
          const insert = "INSERT INTO notes VALUES (1, 'a'), (2, 'b'), (3, 'c') RETURNING id"
          assert.equal(await pagesOf(insert), "INSERT 3: 2 1")
        }
        await connection.query("DELETE FROM notes")
        // These run at once.
        const atOnce: [sql: string, values: Value[], command: string][] = [
          ["INSERT INTO notes VALUES (?, 'a')", ["1"], "INSERT 1"],
          ["INSERT INTO notes VALUES (2, 'a')", [], "INSERT 1"],
          ["DELETE FROM notes", [], "DELETE 2"],
          ["SELECT 1 INTO @x", [], "SELECT 1"],
          ["LOCK TABLES notes READ", [], "LOCK"],
          ["UNLOCK TABLES", [], "UNLOCK"],
          ["", [], ""],
        ]
        for (const [sql, values, command] of atOnce) {
          const portal = await connection.openPortal(sql, values)
          assert.equal(portal.command, command)
          same(portal.fields.length, 0)
          same(await portal.fetch(10), { rows: [], done: true })
          await portal.close()
        }
      })
    })
  })

  test("an error or a cancellation ends the portal, not the connection", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const wrong = await mysqlErrorOf(connection.openPortal("SELEC 1", []))
        assert.equal(wrong.code, "1064")
        await assertUsable(connection)
        await isQuick(() =>
          cancelledBy(connection.openPortal("SELECT SLEEP(30)", [], { timeoutMs: 100 })),
        )
        await assertUsable(connection)
        const abort = new AbortController()
        abort.abort()
        const portal = await connection.openPortal("SELECT * FROM events", [])
        await portal.fetch(1)
        // Nothing runs between two pages.
        await connection.cancel()
        same((await portal.fetch(1)).rows.length, 1)
        await cancelledBy(portal.fetch(1, { signal: abort.signal }))
        // A portal that failed does not pass for one that is done.
        await cancelledBy(portal.fetch(1))
        await portal.close()
        await assertUsable(connection)
      })
    })
  })

  test("a transaction commits, or undoes everything", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        await withConnection(server, async (observer) => {
          const notes = () =>
            readValue(observer, "SELECT COALESCE(GROUP_CONCAT(id ORDER BY id), '') FROM notes")
          const count = await connection.transaction(async (transaction) => {
            await transaction.execute("INSERT INTO notes VALUES (?, ?)", ["1", "one"])
            await transaction.query("INSERT INTO notes VALUES (2, ''); CALL add_note(3)")
            assert.equal(connection.transactionState, "in-transaction")
            assert.equal(await notes(), "")
            return (await transaction.execute("SELECT COUNT(*) FROM notes", [])).rows[0]?.[0]
          })
          assert.equal(count, "3")
          assert.equal(connection.transactionState, "idle")
          assert.equal(await notes(), "1,2,3")

          const mine = await refusalOf(
            connection.transaction(async (transaction) => {
              await transaction.query("DELETE FROM notes")
              throw new RefusedError("mine")
            }),
          )
          assert.equal(mine, "mine")
          // An error that is hidden, after which the server would go on and commit.
          const hidden = await mysqlErrorOf(
            connection.transaction(async (transaction) => {
              await transaction.query("DELETE FROM notes WHERE id = 1")
              await errorOf(transaction.query("INSERT INTO notes VALUES (2, '')"))
              assert.equal(connection.transactionState, "failed")
              const after = transaction.query("DELETE FROM notes")
              assert.match(await refusalOf(after), /of this transaction failed/)
            }),
          )
          same([hidden.code, hidden.problem], ["1062", "constraint"])
          const stopped = connection.transaction(async (transaction) => {
            await transaction.query("DELETE FROM notes")
            await transaction.query("SELECT SLEEP(30)", { timeoutMs: 100 })
          })
          await cancelledBy(stopped)
          assert.equal(connection.transactionState, "idle")
          // MySQL ends this one without an error, and would then commit.
          const hiddenStop = connection.transaction(async (transaction) => {
            await transaction.query("DELETE FROM notes")
            await errorOf(transaction.query("SELECT SLEEP(30)", { timeoutMs: 100 }))
          })
          await cancelledBy(hiddenStop)
          assert.equal(await notes(), "1,2,3")
          await connection.query("DELETE FROM notes")
        })
      })
    })
  })

  test("a deadlock undoes the transaction, and nothing of it runs on its own", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        await withConnection(server, async (other) => {
          await connection.query("INSERT INTO notes VALUES (1, ''), (2, ''), (3, ''), (4, '')")
          // The server gives up the one that wrote less.
          await other.query("BEGIN; UPDATE notes SET text = 'other' WHERE id > 1")
          await connection.query("BEGIN; UPDATE notes SET text = 'mine' WHERE id = 1")
          const waiting = connection.query("UPDATE notes SET text = 'mine' WHERE id = 2")
          const ended = mysqlErrorOf(waiting)
          await pause(300)
          await other.query("UPDATE notes SET text = 'other' WHERE id = 1")
          assert.equal((await ended).code, "1213")
          // The server says nothing of it with its error.
          assert.equal(connection.transactionState, "idle")
          await other.query("ROLLBACK; DELETE FROM notes")
        })
      })
    })
  })

  test("a transaction does not nest, and no statement of it can end it", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        await connection.query("BEGIN")
        assert.match(
          await refusalOf(connection.transaction(async () => {})),
          /already open in this session/,
        )
        await connection.query("ROLLBACK")
        const refused: [sql: string, message: RegExp][] = [
          ["COMMIT", /already run in one transaction/],
          ["START TRANSACTION", /already run in one transaction/],
          ["SAVEPOINT a", /already run in one transaction/],
          ["CREATE TABLE z (a INT)", /^CREATE is refused here: it would commit/],
          ["LOCK TABLES notes READ", /^LOCK is refused here: it would commit/],
          ["SET autocommit = 1", /^SET is refused here: it would commit/],
        ]
        await connection.transaction(async (transaction) => {
          for (const [sql, message] of refused) {
            assert.match(await refusalOf(transaction.query(`SELECT 1; ${sql}`)), message)
            assert.match(await refusalOf(transaction.execute(sql, [])), message)
            assert.match(await refusalOf(transaction.openPortal(sql, [])), message)
          }
          await transaction.query("CREATE TEMPORARY TABLE kept (a INT); DROP TEMPORARY TABLE kept")
        })
        // A procedure is only known by what it did.
        const ended = connection.transaction(async (transaction) => {
          await errorOf(transaction.query("CALL ends_all()"))
          await transaction.query("INSERT INTO notes VALUES (1, '')")
        })
        assert.match(await refusalOf(ended), /of this transaction failed/)
        const inOneText = connection.transaction((transaction) =>
          transaction.query("CALL ends_all(); INSERT INTO notes VALUES (1, '')"),
        )
        assert.match(await refusalOf(inOneText), /ended the transaction that it ran in/)
        const inPortal = connection.transaction((transaction) =>
          transaction.openPortal("CALL ends_all()", []),
        )
        assert.match(await refusalOf(inPortal), /ended the transaction that it ran in/)
        assert.equal(await readValue(connection, "SELECT COUNT(*) FROM notes"), "0")
      })
    })
  })

  test("a transaction that only reads refuses every write", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const attempt = (sql: string) =>
          errorOf(
            connection.transaction((transaction) => transaction.query(sql), { readOnly: true }),
          )
        for (const sql of ["INSERT INTO notes VALUES (1, '')", "DELETE FROM notes"]) {
          const error = await attempt(sql)
          assert.ok(error instanceof MysqlError, String(error))
          assert.equal(error.problem, "read-only")
        }
        for (const sql of [
          ...["CALL add_note(1)", "EXECUTE a", "CREATE TABLE z (a INT)", "TRUNCATE notes"],
          ...["SET GLOBAL max_connections = 10", "SELECT 1 INTO OUTFILE '/tmp/a'"],
          ...["/*!50000 CALL add_note(1) */", "/*!99999 SHOW TABLES */ CALL add_note(1)"],
        ]) {
          const error = await attempt(sql)
          assert.ok(error instanceof RefusedError, `${sql}: ${error}`)
        }
        const rows = await connection.transaction(
          async (transaction) => {
            await transaction.query("SHOW TABLES; EXPLAIN SELECT 1; SET @a = 1")
            const portal = await transaction.openPortal("SELECT d FROM digits", [])
            return (await portal.fetch(20)).rows.length
          },
          { readOnly: true },
        )
        assert.equal(rows, 10)
        // The next one can write.
        await connection.query("INSERT INTO notes VALUES (1, ''); DELETE FROM notes")
      })
    })
  })

  test("a transaction waits for what runs in it, and the others wait for it", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const kept: Transaction[] = []
        const portals: Portal[] = []
        const order: string[] = []
        const work = connection.transaction(async (transaction) => {
          kept.push(transaction)
          portals.push(await transaction.openPortal("SELECT * FROM events", []))
          await portals[0]?.fetch(1)
          void transaction.query("SELECT SLEEP(0.05); INSERT INTO notes VALUES (7, '')")
          order.push("first")
        })
        const other = readValue(connection, "SELECT COUNT(*) FROM notes").then((count) => {
          order.push(`other sees ${count}`)
        })
        await Promise.all([work, other])
        same(order, ["first", "other sees 1"])
        same(await portals[0]?.fetch(1), { rows: [], done: true })
        for (const transaction of kept) {
          assert.match(await refusalOf(transaction.query("SELECT 1")), /is over/)
        }
        await connection.query("DELETE FROM notes")
      })
    })
  })

  test("the next call after a drop connects again, whatever the call", async () => {
    await onEach(servers, async (server) => {
      const relay = await relayTo(server)
      await withConnection(server, async (observer) => {
        await withConnection(
          server,
          async (connection) => {
            same(connection.warnings.length, 0)
            const calls: (() => Promise<unknown>)[] = [
              () => connection.query("SELECT 1"),
              () => connection.execute("SELECT ?", ["1"]),
              async () => (await connection.openPortal("SELECT 1", [])).close(),
              () => connection.transaction((transaction) => transaction.query("SELECT 1")),
              () => Promise.all([connection.query("SELECT 1"), connection.query("SELECT 2")]),
            ]
            const settings = `SELECT CONCAT_WS(' ', @@sql_mode, @@collation_connection, ${
              server.version.isMariaDb ? "@@max_statement_time" : "@@max_execution_time"
            })`
            const before = await readValue(connection, settings)
            for (const call of calls) {
              const id = await idOf(connection)
              await kill(id, observer, relay)
              assert.equal(connection.closed, false)
              await call()
              assert.notEqual(await idOf(connection), id)
              assert.match(connection.warnings.at(-1) ?? "", /lost and opened again/)
            }
            assert.equal(await readValue(connection, settings), before)
          },
          { port: relay.port, statementTimeoutMs: 12_000 },
        )
      })
    })
  })

  test("what was running is not sent again, and a lost transaction is told", async () => {
    await onEach(servers, async (server) => {
      const relay = await relayTo(server)
      await withConnection(server, async (observer) => {
        await withConnection(
          server,
          async (connection) => {
            const id = await idOf(connection)
            const running = connectionErrorOf(
              connection.query("BEGIN; INSERT INTO notes VALUES (1, ''); SELECT SLEEP(30)"),
            )
            const waiting = connectionErrorOf(connection.query("INSERT INTO notes VALUES (2, '')"))
            while (connection.transactionState === "idle") {
              await pause(5)
            }
            await observer.query(`KILL ${id}`)
            const error = await running
            assert.equal(error.problem, "lost")
            assert.match(error.message, /rolled back, unless it was being committed/)
            assert.equal((await waiting).problem, "lost")
            assert.equal(await readValue(connection, "SELECT COUNT(*) FROM notes"), "0")

            await connection.query("BEGIN; INSERT INTO notes VALUES (1, '')")
            await kill(await idOf(connection), observer, relay)
            const insert = connectionErrorOf(connection.query("INSERT INTO notes VALUES (2, '')"))
            assert.match(
              (await insert).message,
              /The transaction that was open is rolled back\. Try/,
            )
            assert.equal(connection.transactionState, "idle")
            assert.equal(await readValue(connection, "SELECT COUNT(*) FROM notes"), "0")

            const inside = await connectionErrorOf(
              connection.transaction(async (transaction) => {
                await transaction.query("INSERT INTO notes VALUES (1, '')")
                const [own] = await transaction.query("SELECT CONNECTION_ID()")
                await kill(own?.rows[0]?.[0] ?? "", observer, relay)
              }),
            )
            assert.equal(inside.problem, "lost")
            assert.equal(await readValue(connection, "SELECT COUNT(*) FROM notes"), "0")
          },
          { port: relay.port },
        )
      })
    })
  })

  test("a connection that goes away ends the portal and those that wait for it", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (observer) => {
        const lost = await open(server)
        const id = await idOf(lost)
        const portal = await lost.openPortal("SELECT * FROM events", [])
        await portal.fetch(1)
        const waiting = connectionErrorOf(lost.query("SELECT 1"))
        await observer.query(`KILL ${id}`)
        assert.equal((await waiting).problem, "lost")
        assert.equal((await connectionErrorOf(portal.fetch(1))).problem, "lost")
        await portal.close()
        await lost.close()
        assert.equal(lost.closed, true)
        assert.equal((await connectionErrorOf(lost.query("SELECT 1"))).problem, "closed")
      })
    })
  })
})
