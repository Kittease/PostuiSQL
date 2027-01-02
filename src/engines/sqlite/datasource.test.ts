// Results of a real SQLite file, read in windows and whole. `test/engines/sqlite/native.test.ts`
// compiles this file and runs it again as a native executable.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { basename } from "node:path"
import { describe, test } from "node:test"
import { errorOf, sent } from "../../../test/helpers/connection.ts"
import { usedMemory } from "../../../test/helpers/memory.ts"
import { timeLimit } from "../../../test/helpers/speed.ts"
import {
  numbersTo,
  openFile,
  pause,
  same,
  slowQuery,
  withFile,
} from "../../../test/helpers/sqlite.ts"
import "../../../test/helpers/whole-runtime.ts"
import type { DataSource } from "../../core/datasource.ts"
import { ConnectionError, isCancelled, RefusedError, ServerError } from "../../core/errors.ts"
import type { Row, Value } from "../../core/result.ts"
import { defaultCacheLimits, WindowCache } from "../../db/window-cache.ts"
import type { SqliteConnection } from "./connection.ts"
import { openDataSource } from "./datasource.ts"
import { runningOwners } from "./owner-process.ts"

const size = 200
const eventCount = 1_000_000

/** A table of some rows, where many have the same `kind`. */
function eventsTo(count: number): string {
  return `CREATE TABLE events (id INTEGER PRIMARY KEY, kind INTEGER, name TEXT, amount REAL);
    INSERT INTO events WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT ${count})
      SELECT i, (i * 7919) % 50, 'event number ' || i, i / 3.0 FROM n`
}

/** The first value of each row of a window. */
async function firstValues(source: DataSource, offset: number, limit = size): Promise<Value[]> {
  const { rows } = await source.fetch(offset, limit)
  return rows.map((row) => row[0] ?? null)
}

/** The first value of each row, as `readAll` gives them, with the sizes of the pages. */
async function wholeOf(source: DataSource): Promise<{ values: Value[]; pages: number[] }> {
  const values: Value[] = []
  const pages: number[] = []
  await source.readAll(async (rows) => {
    pages.push(rows.length)
    for (const row of rows) {
      values.push(row[0] ?? null)
    }
  })
  return { values, pages }
}

async function readOne(connection: SqliteConnection, sql: string): Promise<Value> {
  return (await connection.execute(sql, [])).rows[0]?.[0] ?? null
}

/** The memory of a process in MB, as its system tells it. */
function memoryOf(pid: number): number {
  const isWindows = process.platform === "win32"
  const told = isWindows
    ? spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" })
    : spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" })
  const stdout = String(told.stdout)
  // "node.exe","42","Console","1","51,234 K"
  const text = isWindows ? (stdout.trim().split('","').at(-1) ?? "") : stdout
  return Number(text.replace(/\D/g, "")) / 1024
}

describe("a million rows", () => {
  test("are counted and read to the last one, whatever their order, in windows", async () => {
    await withFile(eventsTo(eventCount), async (connection) => {
      for (const [sql, last] of [
        ["SELECT * FROM events;", "1000000"],
        ["SELECT * FROM events ORDER BY id DESC", "1"],
        // Sorts them all, and nothing but the order of the table tells equal rows apart.
        ["SELECT * FROM events ORDER BY kind", "999971"],
      ] as const) {
        const cache = new WindowCache()
        const start = performance.now()
        const source = await openDataSource(connection, sql, [], { windowSize: size }, cache)
        const opened = performance.now()
        assert.equal(await source.estimateCount(), null)
        // As `G` does, which does not know yet where the end is.
        const count = await source.countRows()
        assert.equal(count, eventCount)
        const values = await firstValues(source, count - size)
        const reached = performance.now()
        same([values.length, values.at(-1)], [size, last], sql)
        same(await firstValues(source, count), [])
        assert.ok(cache.rows <= 2 * size)
        console.log(
          `${process.platform}: ${sql} first window ${(opened - start).toFixed(1)} ms, then to the last row ${(reached - opened).toFixed(1)} ms`,
        )
        assert.ok(reached - opened < timeLimit(3000), sql)
      }
    })
  })

  test("are read whole in the order of the statement, in little memory", async () => {
    await withFile(eventsTo(eventCount), async (connection) => {
      const [owner = 0] = runningOwners()
      for (const sql of ["SELECT * FROM events", "SELECT * FROM events ORDER BY kind"]) {
        const source = await openDataSource(connection, sql)
        // The ids of some windows, by the place of their rows.
        const expected = new Map<number, Value>()
        for (const from of [0, 700_000, eventCount - size]) {
          for (const [index, id] of (await firstValues(source, from)).entries()) {
            expected.set(from + index, id)
          }
        }
        let agreeing = 0
        let read = 0
        let largest = 0
        let pages = 0
        let ours = 0
        let theirs = 0
        const start = performance.now()
        await source.readAll(async (rows) => {
          for (const [index, row] of rows.entries()) {
            if (expected.has(read + index) && expected.get(read + index) === row[0]) {
              agreeing++
            }
          }
          read += rows.length
          largest = Math.max(largest, rows.length)
          if (pages % 20 === 0) {
            ours = Math.max(ours, usedMemory())
            theirs = Math.max(theirs, memoryOf(owner))
          }
          pages++
        })
        console.log(
          `${process.platform}: ${sql} whole in ${(performance.now() - start).toFixed(0)} ms, ${ours.toFixed(0)} MB here and ${theirs.toFixed(0)} MB in the process of SQLite`,
        )
        same([read, largest, agreeing], [eventCount, 5000, 3 * size], sql)
        // Nothing can make the other process free its memory first, and Node does it when it likes:
        // there, this only shows that the rows are not all kept.
        const limit = basename(process.execPath).startsWith("node") ? 400 : 150
        assert.ok(theirs > 0 && theirs < limit, `${theirs} MB in the process of SQLite`)
        assert.ok(ours < 150, `${ours} MB here`)
        assert.equal(await readOne(connection, "SELECT count(*) FROM sqlite_temp_schema"), "0")
      }
    })
  })

  test("do not all stay in memory while they are scrolled through", async () => {
    await withFile(eventsTo(100_000), async (connection) => {
      const cache = new WindowCache()
      const sql = "SELECT * FROM events"
      const source = await openDataSource(connection, sql, [], { windowSize: size }, cache)
      let most = 0
      let next = 1
      for (let offset = 0; offset < 100_000; offset += size) {
        for (const id of await firstValues(source, offset)) {
          assert.equal(id, String(next))
          next++
        }
        most = Math.max(most, cache.rows)
      }
      assert.equal(next, 100_001)
      assert.equal(most, defaultCacheLimits.rows)
    })
  })
})

describe("windows", () => {
  test("follow each other like the whole result, whatever their size and the statement", async () => {
    await withFile(
      `${eventsTo(3000)};
       CREATE INDEX kinds ON events (kind);
       CREATE VIEW kind_counts AS SELECT kind, count(*) AS events FROM events GROUP BY kind`,
      async (connection) => {
        for (const sql of [
          "SELECT id FROM events WHERE kind IN (3, 7) ORDER BY amount DESC",
          "SELECT id, kind FROM events WHERE kind > 10 ORDER BY kind",
          "SELECT id FROM events ORDER BY name LIMIT 700 OFFSET 5",
          "SELECT DISTINCT kind FROM events",
          "SELECT * FROM kind_counts ORDER BY events",
          "SELECT id FROM events UNION SELECT id + 2000 FROM events",
          "SELECT id, 1 FROM events WHERE id < 500 UNION ALL SELECT kind, 2 FROM events ORDER BY 2 DESC",
          "SELECT id, row_number() OVER (ORDER BY name) FROM events",
          "WITH some AS (SELECT id FROM events WHERE id % 3 = 0) SELECT id FROM some -- a comment",
          "SELECT a.id, b.id FROM events a JOIN events b ON b.kind = a.kind WHERE a.id < 20",
          "VALUES (3), (1), (2)",
        ]) {
          const direct = (await connection.execute(sql, [])).rows.map((row) => row[0] ?? null)
          for (const step of [97, 1000]) {
            const source = await openDataSource(connection, sql, [], { windowSize: step })
            const seen: Value[] = []
            for (let offset = 0; offset < direct.length; offset += step) {
              seen.push(...(await firstValues(source, offset, step)))
            }
            same(seen, direct, sql)
            assert.equal(await source.countRows(), direct.length, sql)
          }
          const whole = await wholeOf(await openDataSource(connection, sql))
          same(whole.values, direct, sql)
        }
      },
    )
  })

  test("keep the names, the sources and the classes of the statement", async () => {
    await withFile(
      "CREATE TABLE t (id INTEGER PRIMARY KEY, v, name TEXT); INSERT INTO t VALUES (1, '42', x'00ff'), (2, 42, 'b'), (3, 1.0, NULL)",
      async (connection) => {
        const sql = "SELECT id, id, v, v AS other, name, 1 + 1, id * 2 AS twice FROM t"
        const whole = await connection.execute(sql, [])
        const source = await openDataSource(connection, `${sql};`)
        same(source.fields, whole.fields)
        same((await source.fetch(0, size)).rows, whole.rows)
        const read: Row[] = []
        await source.readAll(async (rows) => {
          read.push(...rows)
        })
        same(read, whole.rows)
      },
    )
  })

  test("take the values of the parameters", async () => {
    await withFile(eventsTo(1000), async (connection) => {
      const sql = "SELECT id FROM events WHERE id > ?1 AND kind <> ?2 AND id > ?1"
      const source = await openDataSource(connection, sql, ["990", "-1"], { windowSize: 5 })
      same(await firstValues(source, 5, 5), ["996", "997", "998", "999", "1000"])
      assert.equal(await source.countRows(), 10)
      assert.equal((await wholeOf(source)).values.length, 10)
      assert.match(
        String(await errorOf(openDataSource(connection, sql, ["990"]))),
        /has no value\. Give one/,
      )
    })
  })

  test("are read once while they are kept, and the end tells the count", async () => {
    await withFile(eventsTo(450), async (connection) => {
      const source = await openDataSource(connection, "SELECT id FROM events")
      await source.fetch(200, size)
      await connection.execute("DELETE FROM events WHERE id > 10", [])
      assert.equal((await firstValues(source, 0))[10], "11")
      source.refresh(() => null)
      assert.equal(await source.estimateCount(), null)
      assert.equal((await firstValues(source, 0)).length, 10)
      same([await source.estimateCount(), await source.countRows()], [10, 10])
      await source.close()
      for (const call of [source.fetch(0, 1), source.countRows(), source.readAll(async () => {})]) {
        const error = await errorOf(call)
        assert.ok(error instanceof ConnectionError && error.problem === "closed", String(error))
      }
    })
  })

  test("tell the errors of the statement as it was typed", async () => {
    await withFile(eventsTo(1), async (connection) => {
      for (const [sql, message] of [
        ["SELECT * FROM", "incomplete input"],
        ["SELECT nope FROM events", "no such column: nope"],
        ["SELECT 1 +", "incomplete input"],
      ] as const) {
        const error = await errorOf(openDataSource(connection, sql))
        assert.ok(error instanceof ServerError, String(error))
        assert.equal(error.message, message)
      }
      const source = await openDataSource(connection, "SELECT id FROM events")
      assert.ok((await errorOf(source.fetch(-1, 10))) instanceof RefusedError)
      assert.ok((await errorOf(source.fetch(0, 0))) instanceof RefusedError)
      assert.match(
        String(await errorOf(openDataSource(connection, "SELECT 1; SELECT 2"))),
        /Only one statement can run at a time here/,
      )
    })
  })

  test("work on a connection that can only read", async () => {
    await withFile(eventsTo(12_000), async (connection, file) => {
      const reader = await openFile(file, true)
      try {
        const source = await openDataSource(reader, "SELECT id FROM events ORDER BY kind")
        const { values, pages } = await wholeOf(source)
        same([values.length, Math.max(...pages) <= 5000], [12_000, true])
        same(values.slice(5000, 5000 + size), await firstValues(source, 5000))
        assert.equal(await source.countRows(), 12_000)
        const write = await errorOf(openDataSource(reader, "DELETE FROM events RETURNING id"))
        assert.ok(write instanceof ServerError && write.problem === "read-only", String(write))
      } finally {
        await reader.close()
      }
      assert.equal(await readOne(connection, "SELECT count(*) FROM events"), "12000")
    })
  })
})

describe("giving up", () => {
  /** Its first window is ready at once, and the next ones take more than a minute. */
  const slow = `SELECT 1 AS n UNION ALL SELECT 2 UNION ALL SELECT i FROM (${slowQuery.replace("count(*), sum(i % 7)", "count(*) AS i")})`

  test("a window or a count stops it, and the next one works", async () => {
    await withFile(eventsTo(10), async (connection) => {
      const source = await openDataSource(connection, slow, [], { windowSize: 1 })
      for (const ask of [
        (signal: AbortSignal) => source.fetch(2, 1, { signal }),
        (signal: AbortSignal) => source.countRows({ signal }),
      ]) {
        const abort = new AbortController()
        const asked = errorOf(ask(abort.signal))
        await pause(100)
        const start = performance.now()
        abort.abort()
        assert.ok(isCancelled(await asked))
        assert.ok(performance.now() - start < timeLimit(50))
        same(await firstValues(source, 1, 1), ["2"])
        assert.ok(performance.now() - start < timeLimit(1500))
        source.refresh(() => null)
      }
      same(connection.warnings, [])
    })
  })

  test("a window that is short does not end the process of SQLite", async () => {
    await withFile(eventsTo(200_000), async (connection) => {
      const before = runningOwners()
      const source = await openDataSource(connection, "SELECT id FROM events ORDER BY name")
      const abort = new AbortController()
      const passed = [1000, 2000, 3000].map((offset) =>
        errorOf(source.fetch(offset, size, { signal: abort.signal })),
      )
      const wanted = firstValues(source, 4000)
      await sent()
      abort.abort()
      for (const error of await Promise.all(passed)) {
        assert.ok(isCancelled(error))
      }
      assert.equal((await wanted).length, size)
      // On a machine that is too busy, the window was stopped: it took long.
      if (timeLimit(1) === 1) {
        same(runningOwners(), before)
      }
    })
  })

  test("a window never costs what the session holds", async () => {
    await withFile(eventsTo(10), async (connection) => {
      const about1s = slow.replace("1000000000", "5000000")
      for (const [prepare, check] of [
        ["CREATE TEMP TABLE mine AS SELECT 7 AS n", "SELECT n FROM mine"],
        ["BEGIN; INSERT INTO events (id) VALUES (77)", "SELECT id FROM events WHERE id = 77"],
      ] as const) {
        await connection.query(prepare)
        const source = await openDataSource(connection, about1s, [], { windowSize: 1 })
        const abort = new AbortController()
        const window = errorOf(source.fetch(2, 1, { signal: abort.signal }))
        await sent()
        abort.abort()
        assert.ok(isCancelled(await window))
        assert.ok((await readOne(connection, check)) !== null)
      }
      assert.equal(connection.transactionState, "in-transaction")
      // Nor does a statement that the user stops, or a whole reading, while a transaction is open.
      const source = await openDataSource(connection, about1s, [], { windowSize: 1 })
      for (const isWhole of [false, true]) {
        const ask = async (signal: AbortSignal): Promise<void> => {
          if (isWhole) {
            await source.readAll(() => Promise.reject(new Error("Nothing should be given.")), {
              signal,
            })
          } else {
            await openDataSource(connection, about1s, [], { signal })
          }
        }
        const abort = new AbortController()
        const asked = errorOf(ask(abort.signal))
        await sent()
        abort.abort()
        assert.ok(isCancelled(await asked))
      }
      await connection.query("COMMIT")
      assert.equal(await readOne(connection, "SELECT count(*) FROM events"), "11")
      assert.equal(await readOne(connection, "SELECT n FROM mine"), "7")
      same(connection.warnings, [])
    })
  })

  test("a statement that the user stops says what the session lost", async () => {
    await withFile("CREATE TEMP TABLE mine (a)", async (connection) => {
      const abort = new AbortController()
      const opening = errorOf(openDataSource(connection, slowQuery, [], { signal: abort.signal }))
      await pause(100)
      abort.abort()
      assert.ok(isCancelled(await opening))
      assert.match(connection.warnings.join(), /temporary tables/)
      assert.equal(await readOne(connection, "SELECT 'usable'"), "usable")
    })
  })
})

describe("every row", () => {
  test("can be given up by the caller and by the source, without a cost", async () => {
    await withFile(
      `${eventsTo(60_000)}; CREATE TEMP TABLE mine AS SELECT 7 AS n`,
      async (connection) => {
        for (const byCaller of [true, false]) {
          const source = await openDataSource(connection, "SELECT * FROM events")
          const abort = new AbortController()
          let pages = 0
          const reading = source.readAll(
            async () => {
              pages++
              if (pages === 5 && byCaller) {
                abort.abort()
              } else if (pages === 5) {
                await source.close()
              }
            },
            { signal: abort.signal },
          )
          assert.ok(isCancelled(await errorOf(reading)))
          assert.equal(pages, 5)
        }
        const source = await openDataSource(connection, "SELECT * FROM events")
        const full = source.readAll(() => Promise.reject(new Error("The disk is full.")))
        assert.match(String(await errorOf(full)), /The disk is full\./)
        assert.equal(await readOne(connection, "SELECT n FROM mine"), "7")
        assert.equal(await readOne(connection, "SELECT count(*) FROM sqlite_temp_schema"), "1")
      },
    )
  })

  test("is of one moment, and what is asked meanwhile comes after the last one", async () => {
    await withFile(eventsTo(20_000), async (connection) => {
      const source = await openDataSource(connection, "SELECT id FROM events")
      let deleting: Promise<unknown> | null = null
      let count = 0
      await source.readAll(async (rows) => {
        deleting ??= connection.execute("DELETE FROM events", [])
        count += rows.length
      })
      assert.equal(count, 20_000)
      await deleting
      assert.equal((await wholeOf(source)).values.length, 0)
    })
  })

  test("is refused once the columns are others", async () => {
    await withFile("CREATE TABLE t (a); INSERT INTO t VALUES (1), (2)", async (connection) => {
      const source = await openDataSource(connection, "SELECT * FROM t")
      // The values changed, and not the columns.
      await connection.query("DELETE FROM t; INSERT INTO t VALUES ('text')")
      same((await wholeOf(source)).values, ["text"])
      await connection.query("ALTER TABLE t ADD COLUMN b")
      assert.match(String(await errorOf(wholeOf(source))), /The columns of this result have/)
      assert.equal(await readOne(connection, "SELECT count(*) FROM t"), "1")
    })
  })

  test("says that the disk is full, and keeps the transaction of the user", async () => {
    await withFile(eventsTo(50_000), async (connection) => {
      const source = await openDataSource(connection, "SELECT * FROM events")
      await connection.query(
        "PRAGMA temp.max_page_count = 20; BEGIN; DELETE FROM events WHERE id = 1",
      )
      const error = await errorOf(wholeOf(source))
      assert.ok(error instanceof ServerError, String(error))
      assert.match(error.message, /no room left on the disk for the temporary file/)
      assert.equal(connection.transactionState, "in-transaction")
      assert.equal(await readOne(connection, "SELECT count(*) FROM events"), "49999")
    })
  })

  test("is read when the user forbade every write with a PRAGMA", async () => {
    await withFile(eventsTo(12_000), async (connection) => {
      await connection.query("PRAGMA query_only = ON")
      const source = await openDataSource(connection, "SELECT id FROM events")
      const { values, pages } = await wholeOf(source)
      same([values.length, values.at(-1), Math.max(...pages) <= 5000], [12_000, "12000", true])
    })
  })
})

describe("a statement that runs once", () => {
  test("keeps its rows, and does not run again", async () => {
    await withFile(
      `CREATE TABLE counters (id INTEGER PRIMARY KEY, hits INTEGER);
       INSERT INTO counters WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM n LIMIT 12000) SELECT id, 0 FROM n`,
      async (connection) => {
        const update = "UPDATE counters SET hits = hits + 1 WHERE id <= ?1 RETURNING hits"
        const source = await openDataSource(connection, update, ["700"])
        same([source.command, source.truncated], ["UPDATE 700", false])
        same(await firstValues(source, 0, 2), ["1", "1"])
        assert.equal((await source.fetch(600, size)).rows.length, 100)
        assert.equal(await source.countRows(), 700)
        assert.equal((await wholeOf(source)).values.length, 700)
        assert.equal(await readOne(connection, "SELECT sum(hits) FROM counters"), "700")

        const all = await openDataSource(connection, "UPDATE counters SET hits = 0 RETURNING id")
        same([all.command, all.truncated], ["UPDATE 12000", true])
        assert.equal(await all.countRows(), 10_000)

        const pragma = await openDataSource(connection, "PRAGMA table_info(counters)")
        same([pragma.command, await pragma.countRows()], ["PRAGMA", 2])
        const silent = await openDataSource(connection, "CREATE TABLE other (a)")
        same([silent.command, silent.fields], ["CREATE TABLE", []])
      },
    )
  })
})

describe("a portal", () => {
  test("only runs a query for the rows that will be read", async () => {
    await withFile(eventsTo(10), async (connection) => {
      const start = performance.now()
      // Whole, it would take about 20 s and fill the disk.
      const endless = numbersTo(200_000_000)
      const portal = await connection.openPortal(endless, [], { maxRows: 101 })
      assert.equal((await portal.fetch(100)).done, false)
      const last = await portal.fetch(100)
      same([last.rows, last.done], [[["101", "row 101"]], true])
      assert.ok(performance.now() - start < timeLimit(500))
      const write = "INSERT INTO events (id) VALUES (11), (12), (13) RETURNING id"
      const written = await connection.openPortal(write, [], { maxRows: 1 })
      assert.equal((await written.fetch(10)).rows.length, 3)
    })
  })
})
