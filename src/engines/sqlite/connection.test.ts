// A real SQLite file, in a real process. `test/engines/sqlite/native.test.ts` compiles this file and
// runs it again as a native executable.
import assert from "node:assert/strict"
import { constants, copyFileSync, existsSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { describe, test } from "node:test"
import { errorOf, sent } from "../../../test/helpers/connection.ts"
import { timeLimit } from "../../../test/helpers/speed.ts"
import {
  fileName,
  fileTarget,
  newFile,
  numbersTo,
  openFile,
  pause,
  same,
  slowQuery,
  withFile,
  withFolder,
} from "../../../test/helpers/sqlite.ts"
import "../../../test/helpers/whole-runtime.ts"
import type { RequestOptions } from "../../core/connection.ts"
import {
  ConnectionError,
  isCancelled,
  RefusedError,
  ServerError,
  type ServerProblem,
} from "../../core/errors.ts"
import type { Value } from "../../core/result.ts"
import type { SqliteConnection } from "./connection.ts"
import { type ListedStatement, maxAnswerRows } from "./database-file.ts"
import { runningOwners } from "./owner-process.ts"
import { createConnectionService } from "./service.ts"
import { createTypeRegistry } from "./types.ts"

const table = "CREATE TABLE t (id INTEGER PRIMARY KEY, name VARCHAR(20) NOT NULL UNIQUE, v)"

/** The first value of a query. */
async function readOne(connection: SqliteConnection, sql: string): Promise<string | null> {
  return (await connection.execute(sql, [])).rows[0]?.[0] ?? null
}

/** The sentence of a file that cannot be opened, without its path. */
async function openingFailure(file: string, readOnly = false): Promise<string> {
  const before = runningOwners()
  const error = await errorOf(openFile(file, readOnly))
  assert.ok(error instanceof ConnectionError, String(error))
  assert.equal(error.problem, "unreachable")
  same(runningOwners(), before)
  return error.message.replaceAll(file, "FILE")
}

async function serverError(running: Promise<unknown>): Promise<ServerError> {
  const error = await errorOf(running)
  assert.ok(error instanceof ServerError, String(error))
  return error
}

async function refusal(running: Promise<unknown>): Promise<string> {
  const error = await errorOf(running)
  assert.ok(error instanceof RefusedError, String(error))
  return error.message
}

describe("opening a file", () => {
  test("starts nothing before it is asked to, and one process then", async () => {
    await withFolder(async (folder) => {
      const service = createConnectionService()
      same(runningOwners(), [])
      const connection = await service.connect(fileTarget(newFile(folder)), null)
      assert.equal(runningOwners().length, 1)
      assert.match(connection.server.version, /^3\.\d+\.\d+$/)
      assert.ok(connection.server.versionNumber >= 3_035_000)
      assert.equal(connection.server.encrypted, false)
      assert.equal(connection.sessionId, null)
      same([connection.warnings, connection.closed], [[], false])
      await connection.close()
      await connection.close()
      assert.equal(connection.closed, true)
      const error = await errorOf(connection.query("SELECT 1"))
      assert.ok(error instanceof ConnectionError)
      assert.equal(error.problem, "closed")
    })
  })

  test("refuses a file that is missing, and does not create it", async () => {
    await withFolder(async (folder) => {
      const sentence = "There is no file FILE. Check its path: PostuiSQL does not create it."
      for (const readOnly of [false, true]) {
        assert.equal(await openingFailure(join(folder, fileName), readOnly), sentence)
      }
      same(readdirSync(folder), [])
    })
  })

  test("refuses a folder and a file that is not a database", async () => {
    await withFolder(async (folder) => {
      assert.equal(
        await openingFailure(folder),
        "FILE is a folder. Give the path of a SQLite file.",
      )
      const file = join(folder, fileName)
      writeFileSync(file, "This is not a database. ".repeat(50))
      for (const readOnly of [false, true]) {
        assert.equal(
          await openingFailure(file, readOnly),
          "FILE is not a SQLite database, or it is encrypted.",
        )
      }
    })
  })

  test("says that another program locks the file", async () => {
    await withFile(table, async (connection, file) => {
      await connection.query("BEGIN EXCLUSIVE")
      assert.equal(
        await openingFailure(file),
        "FILE is locked: another program is using it, and was not done after 200 ms. Try again when it is.",
      )
      await connection.query("COMMIT")
      const second = await openFile(file)
      await second.close()
    })
  })

  test("says on a read-only profile that a crash left a change to undo", async () => {
    await withFile(table, async (connection, file) => {
      await fill(connection)
      // So little memory that the change goes to the file before its end.
      await connection.query("PRAGMA cache_size = 5; BEGIN; UPDATE t SET v = 'changed ' || name")
      const crashed = join(dirname(file), "crashed é.db")
      // On Windows, scriptc 0.6.0 misreads these names when it is given no mode.
      copyFileSync(file, crashed, constants.COPYFILE_EXCL)
      copyFileSync(`${file}-journal`, `${crashed}-journal`, constants.COPYFILE_EXCL)
      await connection.query("ROLLBACK")

      assert.equal(
        await openingFailure(crashed, true),
        "FILE was left in the middle of a change by a program that stopped. That change must be undone before the file can be read, and this connection is read-only. Open the file once with a profile that can write, then try again.",
      )
      const writer = await openFile(crashed)
      assert.equal(await readOne(writer, "SELECT count(*) FROM t WHERE v IS NOT NULL"), "0")
      await writer.close()
      const reader = await openFile(crashed, true)
      assert.equal(await readOne(reader, "SELECT count(*) FROM t"), "5000")
      await reader.close()
    })
  })

  test("can be given up and has a time limit, and leaves no process", async () => {
    await withFolder(async (folder) => {
      const target = fileTarget(newFile(folder))
      const service = createConnectionService()
      const before = new AbortController()
      before.abort()
      assert.ok(
        isCancelled(await errorOf(service.connect(target, null, { signal: before.signal }))),
      )
      const during = new AbortController()
      const opening = errorOf(service.connect(target, null, { signal: during.signal }))
      during.abort()
      assert.ok(isCancelled(await opening))
      same(runningOwners(), [])

      // The opening waits for the lock, so that the limit always comes first.
      const holder = await openFile(target.database)
      await holder.query("BEGIN EXCLUSIVE")
      const late = await errorOf(service.connect(target, null, { timeoutMs: 100 }))
      assert.ok(late instanceof ConnectionError)
      assert.equal(late.problem, "timeout")
      assert.equal(runningOwners().length, 1)
      await holder.close()
      same(runningOwners(), [])
    })
  })
})

/** Puts 5,000 rows in `t`. */
async function fill(connection: SqliteConnection): Promise<void> {
  await connection.query(`DELETE FROM t; INSERT INTO t (id, name) ${numbersTo(5000)}`)
}

describe("running statements", () => {
  test("gives one result for each, whatever is around and inside them", async () => {
    await withFile(table, async (connection) => {
      const results = await connection.query(`
        -- a comment; with a semicolon
        CREATE TABLE log (what TEXT);
        CREATE TRIGGER added AFTER INSERT ON t BEGIN
          INSERT INTO log VALUES ('one;'); INSERT INTO log VALUES (new.name); END;;
        INSERT INTO t (name) VALUES ('é;😀'), ('b') /* ; */;
        SELECT what FROM log; -- the end`)
      same(
        results.map(({ command, rowCount, rows }) => [command, rowCount, rows]),
        [
          ["CREATE TABLE", null, []],
          ["CREATE TRIGGER", null, []],
          ["INSERT 0 2", 2, []],
          ["SELECT 4", 4, [["one;"], ["é;😀"], ["one;"], ["b"]]],
        ],
      )
      const nothing = { fields: [], rows: [], command: "", rowCount: null, notices: [] }
      same(await connection.query(" ; -- nothing"), [nothing])
      same(await connection.execute("", []), nothing)
    })
  })

  test("stops at the first that fails, and the connection goes on", async () => {
    await withFile(table, async (connection) => {
      const error = await serverError(
        connection.query("INSERT INTO t (name) VALUES ('a'); SELECT nope; DELETE FROM t"),
      )
      same(
        [error.message, error.code, error.problem],
        ["no such column: nope", "SQLITE_ERROR", "other"],
      )
      assert.equal(await readOne(connection, "SELECT count(*) FROM t"), "1")
    })
  })

  test("gives every kind of value as text", async () => {
    await withFile(table, async (connection) => {
      const { rows } = await connection.execute(
        "SELECT NULL, 9223372036854775807, 1.5, 3.0, -2e20, 'é漢😀', x'00ff', ''",
        [],
      )
      same(rows, [
        [
          null,
          "9223372036854775807",
          "1.5",
          "3.0",
          "-200000000000000000000.0",
          "é漢😀",
          "\\x00ff",
          "",
        ],
      ])
    })
  })

  test("says where each column comes from, with the numbers of the connection", async () => {
    await withFile(`${table}; CREATE VIEW names AS SELECT name FROM t`, async (connection) => {
      const { numbers } = connection
      const { fields } = await connection.execute(
        "SELECT id, NAME AS n, v, id + 1, count(*) FROM T AS q",
        [],
      )
      const main = numbers.table("main", "t")
      assert.ok(main > 0)
      same(
        fields.map(({ name, tableOid, columnNumber }) => [name, tableOid, columnNumber]),
        [
          ["id", main, numbers.column(main, "id")],
          ["n", main, numbers.column(main, "name")],
          ["v", main, numbers.column(main, "v")],
          ["id + 1", 0, 0],
          ["count(*)", 0, 0],
        ],
      )
      // The sum is NULL, which has no type.
      const types = createTypeRegistry(connection.types)
      same(
        fields.map((field) => types.nameOf(field)),
        ["INTEGER", "VARCHAR(20)", "ANY", "ANY", "INTEGER"],
      )
      const view = await connection.execute("SELECT * FROM names", [])
      // Its rows are not those of the table.
      assert.equal(view.fields[0]?.tableOid, numbers.table("main", "names"))
    })
  })

  test("binds the values, and refuses too few and too many before anything runs", async () => {
    await withFile(table, async (connection) => {
      const insert = "INSERT INTO t (name, v) VALUES (?1, ?2) RETURNING id, name, v"
      const hostile = "'); DROP TABLE t; --"
      const added = await connection.execute(insert, [hostile, null])
      same(added.rows, [["1", hostile, null]])
      same([added.command, added.rowCount], ["INSERT 0 1", 1])
      assert.match(await refusal(connection.execute(insert, ["a"])), /has no value/)
      assert.match(await refusal(connection.execute(insert, ["a", "b", "c"])), /more values than/)
      // The dialect writes a name that is used twice as the same number.
      same((await connection.execute("SELECT ?1, ?2, ?1", ["a", "b"])).rows, [["a", "b", "a"]])
      assert.match(await refusal(connection.execute("SELECT ?, '?'", [])), /has no value/)
      assert.match(
        await refusal(connection.execute("DELETE FROM t; DELETE FROM t", [])),
        /Only one statement/,
      )
      assert.equal(await readOne(connection, "SELECT count(*) FROM t"), "1")
      assert.equal(await readOne(connection, "SELECT '?' -- one; comment"), "?")
      const found = await connection.execute("SELECT name FROM t WHERE id = ? LIMIT ?", ["1", "5"])
      same(found.rows, [[hostile]])
    })
  })

  test("gives more rows than an answer holds", async () => {
    await withFile(table, async (connection) => {
      const count = 2 * maxAnswerRows + 1
      const { rows, command } = await connection.execute(numbersTo(count), [])
      same([rows.length, command], [count, `SELECT ${count}`])
      assert.ok(rows.every(([id], index) => id === String(index + 1)))
    })
  })

  test("says what a constraint refused, and where", async () => {
    const setup = `${table}; CREATE TABLE s (a INTEGER CONSTRAINT positive CHECK (a > 0),
      t_id INTEGER REFERENCES t (id)) STRICT; INSERT INTO t (id, name) VALUES (1, 'a')`
    await withFile(setup, async (connection) => {
      const cases: readonly (readonly [
        string,
        string,
        ServerProblem,
        string | null,
        string | null,
      ])[] = [
        [
          "INSERT INTO t (name) VALUES ('a')",
          "SQLITE_CONSTRAINT_UNIQUE",
          "constraint",
          "name",
          null,
        ],
        [
          "INSERT INTO t (name) VALUES (NULL)",
          "SQLITE_CONSTRAINT_NOTNULL",
          "constraint",
          "name",
          null,
        ],
        [
          "INSERT INTO t (id, name) VALUES (1, 'b')",
          "SQLITE_CONSTRAINT_PRIMARYKEY",
          "constraint",
          "id",
          null,
        ],
        ["INSERT INTO s VALUES (0, 1)", "SQLITE_CONSTRAINT_CHECK", "constraint", null, "positive"],
        ["INSERT INTO s VALUES (1, 9)", "SQLITE_CONSTRAINT_FOREIGNKEY", "constraint", null, null],
        ["INSERT INTO s VALUES ('b', 1)", "SQLITE_CONSTRAINT_DATATYPE", "value", "a", null],
        ["INSERT INTO t (id, name) VALUES ('b', 'b')", "SQLITE_MISMATCH", "value", null, null],
      ]
      for (const [sql, code, problem, column, constraint] of cases) {
        const error = await serverError(connection.query(sql))
        same(
          [error.code, error.problem, error.column, error.constraint],
          [code, problem, column, constraint],
          sql,
        )
      }
    })
  })

  test("says that another program locks the file, and works once it is done", async () => {
    await withFile(table, async (connection, file) => {
      const other = await openFile(file)
      await other.query("BEGIN IMMEDIATE")
      const error = await serverError(connection.query("INSERT INTO t (name) VALUES ('a')"))
      same(
        [error.code, error.message],
        [
          "SQLITE_BUSY",
          "The file is locked: another program is using it, and was not done after 200 ms. Try again when it is.",
        ],
      )
      await other.close()
      await connection.query("INSERT INTO t (name) VALUES ('a')")
    })
  })

  test("a read-only connection refuses writes", async () => {
    await withFile(`${table}; INSERT INTO t (name) VALUES ('a')`, async (_, file) => {
      const reader = await openFile(file, true)
      for (const sql of ["DELETE FROM t", "CREATE TABLE z (a)"]) {
        assert.equal((await serverError(reader.query(sql))).problem, "read-only")
      }
      assert.ok((await errorOf(reader.query("VACUUM INTO 'copy.db'"))) instanceof ServerError)
      assert.equal(existsSync("copy.db"), false)
      assert.equal(await readOne(reader, "SELECT count(*) FROM t"), "1")
      await reader.close()
    })
  })
})

describe("portals", () => {
  test("give the rows in pages of any size, and keep the turn until their end", async () => {
    await withFile(table, async (connection) => {
      const portal = await connection.openPortal(numbersTo(12_000), [])
      const next = readOne(connection, "SELECT 'after'")
      same(
        portal.fields.map(({ name }) => name),
        ["i", "name"],
      )
      const first = await portal.fetch(10)
      same([first.rows.length, first.done, first.rows[9]?.[0]], [10, false, "10"])
      assert.equal(portal.command, null)
      const second = await portal.fetch(11_000)
      same([second.rows.length, second.done], [11_000, false])
      const last = await portal.fetch(1000)
      same([last.rows.length, last.done, last.rows.at(-1)?.[0]], [990, true, "12000"])
      same(await portal.fetch(1), { rows: [], done: true })
      assert.equal(portal.command, "SELECT 12000")
      assert.equal(await next, "after")
    })
  })

  test("can be closed before their end, and are over at once without rows", async () => {
    await withFile(table, async (connection) => {
      const portal = await connection.openPortal(numbersTo(12_000), [])
      await portal.fetch(1)
      await portal.close()
      await portal.close()
      const write = await connection.openPortal("INSERT INTO t (name) VALUES (?)", ["a"])
      same([write.command, write.fields], ["INSERT 0 1", []])
      same(await write.fetch(1), { rows: [], done: true })
      assert.ok((await errorOf(connection.openPortal("SELECT nope", []))) instanceof ServerError)
      assert.equal(await readOne(connection, "SELECT count(*) FROM t"), "1")
    })
  })
})

describe("transactions", () => {
  const add = "INSERT INTO t (name) VALUES (?)"
  const count = (connection: SqliteConnection) => readOne(connection, "SELECT count(*) FROM t")

  test("are committed when the work returns, and undone when it throws", async () => {
    await withFile(table, async (connection) => {
      const value = await connection.transaction(async (transaction) => {
        await transaction.execute(add, ["a"])
        assert.equal(connection.transactionState, "in-transaction")
        await transaction.query("INSERT INTO t (name) VALUES ('b')")
        return "done"
      })
      same([value, connection.transactionState], ["done", "idle"])
      const error = await errorOf(
        connection.transaction(async (transaction) => {
          await transaction.execute(add, ["c"])
          throw new Error("changed my mind")
        }),
      )
      assert.equal((error as Error).message, "changed my mind")
      assert.equal(await count(connection), "2")
    })
  })

  test("are undone when a statement failed and nobody said so", async () => {
    await withFile(table, async (connection) => {
      const error = await serverError(
        connection.transaction(async (transaction) => {
          await transaction.execute(add, ["a"])
          await transaction.execute(add, ["a"]).catch(() => {})
          await transaction.execute(add, ["b"])
        }),
      )
      assert.equal(error.problem, "constraint")
      assert.equal(await count(connection), "0")
    })
  })

  test("write nothing more once SQLite ended them", async () => {
    await withFile(table, async (connection) => {
      const error = await serverError(
        connection.transaction(async (transaction) => {
          await transaction.execute(add, ["a"])
          await transaction
            .execute("INSERT OR ROLLBACK INTO t (name) VALUES ('a')", [])
            .catch(() => {})
          await transaction.execute(add, ["alone"])
        }),
      )
      assert.equal(error.problem, "constraint")
      assert.equal(await count(connection), "0")
    })
  })

  test("refuse to nest, to be ended from inside, and to go on after their end", async () => {
    await withFile(table, async (connection) => {
      for (const sql of ["COMMIT", "SAVEPOINT a", "SELECT 1; END"]) {
        const message = await refusal(
          connection.transaction((transaction) => transaction.query(sql)),
        )
        assert.match(message, /already run in one transaction/)
      }
      const late = await connection.transaction(async (transaction) => transaction)
      assert.match(await refusal(late.query("SELECT 1")), /This transaction is over/)
      await connection.query("BEGIN")
      assert.equal(connection.transactionState, "in-transaction")
      const nested = connection.transaction(async () => {})
      assert.match(await refusal(nested), /A transaction is already open/)
      assert.match(await refusal(connection.executeAll([])), /A transaction is already open/)
      await connection.query("ROLLBACK")
      assert.equal(connection.transactionState, "idle")
    })
  })

  test("that may write keep the others from writing from their start, and wait for them", async () => {
    await withFile(table, async (connection, file) => {
      const other = await openFile(file)
      try {
        const locked = /^The file is locked: another program is using it/
        await connection.transaction(async (transaction) => {
          await transaction.query("SELECT 1")
          const error = await serverError(other.query("INSERT INTO t (name) VALUES ('b')"))
          assert.match(error.message, locked)
          await transaction.execute(add, ["a"])
        })
        await other.query("BEGIN IMMEDIATE")
        let isStarted = false
        const error = await serverError(
          connection.transaction(async () => {
            isStarted = true
          }),
        )
        assert.match(error.message, locked)
        same([isStarted, connection.transactionState], [false, "idle"])
        // One that only reads does not wait for the others, nor keeps them waiting.
        const read = await connection.transaction(
          (transaction) => transaction.execute("SELECT name FROM t", []),
          { readOnly: true },
        )
        same(read.rows, [["a"]])
        await other.query("ROLLBACK")
      } finally {
        await other.close()
      }
    })
  })

  test("that only read cannot write, whatever is run", async () => {
    await withFile(`${table}; INSERT INTO t (name) VALUES ('a')`, async (connection, file) => {
      for (const sql of ["DELETE FROM t", "PRAGMA query_only = 0; DELETE FROM t"]) {
        const error = await serverError(
          connection.transaction((transaction) => transaction.query(sql), { readOnly: true }),
        )
        assert.equal(error.problem, "read-only")
      }
      const other = join(dirname(file), "other.db")
      const attach = connection.transaction(
        (transaction) => transaction.query(`ATTACH '${other}' AS o; CREATE TABLE o.z (a)`),
        { readOnly: true },
      )
      assert.ok((await errorOf(attach)) instanceof ServerError)
      assert.equal(existsSync(other), false)
      const read = await connection.transaction(
        (transaction) => transaction.execute("SELECT name FROM t", []),
        { readOnly: true },
      )
      same(read.rows, [["a"]])
      await connection.query("DELETE FROM t")
      assert.equal(await count(connection), "0")
    })
  })

  test("close the portal that is left open", async () => {
    await withFile(table, async (connection) => {
      await connection.transaction(async (transaction) => {
        const portal = await transaction.openPortal(numbersTo(12_000), [])
        await portal.fetch(1)
      })
      let late: Promise<unknown> = Promise.resolve()
      await connection.transaction(async (transaction) => {
        void transaction.query("SELECT 1")
        late = transaction.openPortal(numbersTo(12_000), [])
      })
      await late
      assert.equal(await count(connection), "0")
    })
  })
})

describe("stopping a statement", () => {
  const added = "INSERT INTO t (name) VALUES ('a')"

  test("by cancel, by its signal or by its time limit, and the next one works", async () => {
    await withFile(`${table}; ${added}`, async (connection) => {
      const controller = new AbortController()
      for (const way of ["cancel", "signal", "limit"]) {
        const options: RequestOptions =
          way === "signal"
            ? { signal: controller.signal }
            : way === "limit"
              ? { timeoutMs: 150 }
              : {}
        const message =
          way === "limit"
            ? "The statement was stopped after its time limit of 150 ms."
            : "The statement was cancelled."
        const running = serverError(connection.query(slowQuery, options))
        await pause(100)
        const start = performance.now()
        if (way === "cancel") {
          await connection.cancel()
        } else if (way === "signal") {
          controller.abort()
        }
        const error = await running
        const took = performance.now() - start
        same([error.message, error.problem], [message, "cancelled"])
        assert.ok(isCancelled(error))
        assert.ok(took < timeLimit(100) + 50, `stopped after ${took} ms`)
        assert.equal(await readOne(connection, "SELECT count(*) FROM t"), "1")
        // Nothing was lost, so nothing is said.
        same(connection.warnings, [])
      }
    })
  })

  test("does nothing when none runs", async () => {
    await withFile(table, async (connection) => {
      await connection.query("CREATE TEMP TABLE kept (a)")
      await connection.cancel()
      assert.equal(await readOne(connection, "SELECT count(*) FROM kept"), "0")
    })
  })

  test("tells what is lost: the open transaction, then what the session held", async () => {
    await withFile(table, async (connection) => {
      await connection.query(`BEGIN; ${added}`)
      const running = serverError(connection.query(slowQuery))
      await pause(100)
      await connection.cancel()
      const undone = "The open transaction was undone: nothing that it changed was saved."
      assert.equal((await running).message, `The statement was cancelled. ${undone}`)
      const reopened =
        "A statement of SQLite only stops when its session ends, so the file was opened again."
      same(connection.warnings, [`${reopened} ${undone}`])
      assert.equal(connection.transactionState, "idle")
      assert.equal(await readOne(connection, "SELECT count(*) FROM t"), "0")

      await connection.query("CREATE TEMP TABLE kept (a)")
      same(connection.warnings, [], "a new loss must be told again")
      const second = serverError(connection.query(slowQuery))
      await pause(100)
      await connection.cancel()
      await second
      same(connection.warnings, [
        `${reopened} What the session held is gone: temporary tables, attached files, settings made with PRAGMA.`,
      ])
    })
  })

  test("inside of transaction undoes it, and runs nothing more in it", async () => {
    await withFile(table, async (connection) => {
      // The second one takes as long as on a slow machine, and the moment of the stop must not change.
      const addedSlowly = `INSERT INTO t (name) SELECT 'a' FROM (${slowQuery.replace("1000000000", "5000000")})`
      for (const first of [added, addedSlowly]) {
        const controller = new AbortController()
        const error = await serverError(
          connection.transaction(async (transaction) => {
            await transaction.query(first)
            const slow = errorOf(transaction.query(slowQuery, { signal: controller.signal }))
            await sent()
            controller.abort()
            await slow
            await transaction.query(added)
          }),
        )
        assert.equal(error.problem, "cancelled")
        assert.equal(await readOne(connection, "SELECT count(*) FROM t"), "0")
        same(connection.warnings, [])
      }
    })
  })

  test("before the turn of a call of transaction never sends it, and undoes the others", async () => {
    await withFile(table, async (connection) => {
      const before = runningOwners()
      // The second time, the answer to the first call is there when the program stops the other one.
      for (const busyMs of [0, 20]) {
        const controller = new AbortController()
        const error = await serverError(
          connection.transaction(async (transaction) => {
            const first = transaction.query(added)
            const second = errorOf(transaction.query(added, { signal: controller.signal }))
            await sent()
            const until = performance.now() + busyMs
            while (performance.now() < until) {
              // Nothing is read meanwhile.
            }
            controller.abort()
            await first
            throw await second
          }),
        )
        assert.equal(error.problem, "cancelled")
        assert.equal(await readOne(connection, "SELECT count(*) FROM t"), "0")
        same(connection.warnings, [])
      }
      // To stop a call that was sent ends the process, and also says that it was cancelled.
      same(runningOwners(), before)
    })
  })

  test("gives up the wait of a call without touching the one that runs", async () => {
    await withFile(table, async (connection) => {
      const portal = await connection.openPortal("SELECT 1", [])
      const controller = new AbortController()
      const waiting = errorOf(connection.query(added, { signal: controller.signal }))
      controller.abort()
      assert.ok(isCancelled(await waiting))
      same((await portal.fetch(1)).rows, [["1"]])
      assert.equal(await readOne(connection, "SELECT count(*) FROM t"), "0")
    })
  })

  test("undoes a change that was half written, also when the connection is closed", async () => {
    await withFile(table, async (connection, file) => {
      await fill(connection)
      const journal = `${file}-journal`
      const slowUpdate = `UPDATE t SET v = (${slowQuery.replace("count(*), ", "")}) WHERE id = 1`
      for (const stop of [() => connection.cancel(), () => connection.close()]) {
        await connection.query("PRAGMA cache_size = 5; BEGIN; UPDATE t SET v = name")
        assert.ok(statSync(journal).size > 0)
        const running = errorOf(connection.query(slowUpdate))
        await pause(100)
        await stop()
        await running
        if (!connection.closed) {
          assert.equal(await readOne(connection, "SELECT count(*) FROM t WHERE v IS NOT NULL"), "0")
        }
      }
      same(runningOwners(), [])
      const reader = await openFile(file, true)
      assert.equal(await readOne(reader, "SELECT count(*) FROM t WHERE v IS NOT NULL"), "0")
      assert.equal(await readOne(reader, "PRAGMA integrity_check"), "ok")
      await reader.close()
    })
  })
})

describe("a process that stops by itself", () => {
  const kill = async (signal: NodeJS.Signals = "SIGKILL") => {
    const [killed = 0] = runningOwners()
    process.kill(killed, signal)
    // Another one may already have taken its place.
    while (runningOwners().includes(killed)) {
      await pause(5)
    }
  }

  test("is started again by the next call", async () => {
    await withFile(table, async (connection) => {
      await kill()
      assert.equal(await readOne(connection, "SELECT count(*) FROM t"), "0")
      same(connection.warnings, [])
    })
  })

  test("is told apart from one that a signal stopped", async () => {
    await withFile(table, async (connection) => {
      const running = errorOf(connection.query(slowQuery))
      await pause(100)
      await kill("SIGTERM")
      const error = await running
      assert.ok(error instanceof ConnectionError)
      assert.equal(error.problem, "lost")
      // Windows has no signals: the process was ended, and nothing says how.
      const how = process.platform === "win32" ? /stopped by itself/ : /was stopped by SIGTERM/
      assert.match(error.message, how)
      assert.equal(await readOne(connection, "SELECT count(*) FROM t"), "0")
    })
  })

  test("rejects what it was running, and the open transaction is told once", async () => {
    await withFile(table, async (connection) => {
      const running = errorOf(connection.query(slowQuery))
      await pause(100)
      await kill()
      const error = await running
      assert.ok(error instanceof ConnectionError)
      assert.equal(error.problem, "lost")

      await connection.query("BEGIN; INSERT INTO t (name) VALUES ('a')")
      await kill()
      const told = await errorOf(connection.query("INSERT INTO t (name) VALUES ('b')"))
      assert.ok(told instanceof ConnectionError)
      assert.match(told.message, /The open transaction was undone/)
      assert.equal(await readOne(connection, "SELECT count(*) FROM t"), "0")
    })
  })
})

describe("a list of statements", () => {
  const update = "UPDATE t SET v = ? WHERE id = ? RETURNING id, v"

  function listed(
    sql: string,
    params: readonly Value[],
    expectedRows: number | null,
  ): ListedStatement {
    return { sql, params, expectedRows }
  }

  test("runs in one transaction and gives each its rows", async () => {
    await withFile(table, async (connection) => {
      await fill(connection)
      const result = await connection.executeAll([
        listed(update, ["x", "1"], 1),
        listed("DELETE FROM t WHERE id > ?", ["4990"], null),
        listed(update, ["y", "2"], 1),
        listed("SELECT id FROM t", [], null),
      ])
      assert.ok(result.ok)
      same(
        result.results.map(({ command, rows }) => [command, rows.length, rows[0]]),
        [
          ["UPDATE 1", 1, ["1", "x"]],
          ["DELETE 10", 0, undefined],
          ["UPDATE 1", 1, ["2", "y"]],
          ["SELECT 4990", 4990, ["1"]],
        ],
      )
      assert.equal(connection.transactionState, "idle")
    })
  })

  test("writes nothing when one fails, finds another count of rows, or cannot be kept", async () => {
    const setup = `${table}; CREATE TABLE s (t_id INTEGER REFERENCES t (id) DEFERRABLE INITIALLY DEFERRED)`
    await withFile(setup, async (connection) => {
      await fill(connection)
      const first = listed(update, ["x", "1"], 1)
      const conflict = await connection.executeAll([first, listed(update, ["x", "9999"], 1)])
      assert.ok(!conflict.ok)
      same([conflict.failedAt, conflict.error, conflict.rowCount], [1, null, 0])
      const wrong = await connection.executeAll([
        first,
        listed("UPDATE t SET name = NULL WHERE id = 1", [], 1),
        first,
      ])
      assert.ok(!wrong.ok)
      same([wrong.failedAt, wrong.error?.problem], [1, "constraint"])
      const late = await connection.executeAll([
        first,
        listed("INSERT INTO s VALUES (9999)", [], 1),
      ])
      assert.ok(!late.ok)
      same([late.failedAt, late.error?.problem], [null, "constraint"])
      const ending = connection.executeAll([first, listed("COMMIT", [], null)])
      assert.match(await refusal(ending), /COMMIT is refused here/)
      const short = connection.executeAll([listed(update, ["x"], null)])
      assert.match(await refusal(short), /has no value/)
      assert.equal(await readOne(connection, "SELECT count(*) FROM t WHERE v IS NOT NULL"), "0")
    })
  })

  test("of 1,000 updates by key takes one exchange, far below 200 ms", async () => {
    await withFile(table, async (connection) => {
      await fill(connection)
      const statements = Array.from({ length: 1000 }, (_, index) =>
        listed(update, [`changed ${index}`, String(index + 1)], 1),
      )
      const start = performance.now()
      const result = await connection.executeAll(statements)
      const took = performance.now() - start
      assert.ok(result.ok)
      console.log(`${process.platform}: 1,000 updates in ${took.toFixed(1)} ms`)
      assert.ok(took < timeLimit(200), `${took} ms`)
      assert.equal(
        await readOne(connection, "SELECT count(*) FROM t WHERE v LIKE 'changed%'"),
        "1000",
      )
    })
  })
})
