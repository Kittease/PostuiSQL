// Reads real results in windows, and measures it on a table of a million rows.
// `test/connection-native.int.test.ts` compiles this file and runs it again as a native executable.

import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionsTo,
  errorOf,
  patient,
  pgErrorOf,
  readValue,
  same,
  sent,
} from "../../../test/helpers/connection.ts"
import { createTestDatabase } from "../../../test/helpers/db.ts"
import { usedMemory } from "../../../test/helpers/memory.ts"
import { timeLimit } from "../../../test/helpers/speed.ts"
import type { ApplyResult, Change } from "../../core/change.ts"
import type { Connection } from "../../core/connection.ts"
import type { DataSource } from "../../core/datasource.ts"
import { isCancelled } from "../../core/errors.ts"
import type { Row, Value } from "../../core/result.ts"
import { defaultCacheLimits, WindowCache } from "../../db/window-cache.ts"
import { csvWriter } from "../../io/csv.ts"
import { openConnection } from "../../pg/reconnect.ts"
import { createCatalogService } from "./catalog.ts"
import { createDataService } from "./data.ts"
import { openDataSource } from "./datasource.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)

const events = "SELECT * FROM audit.events;"
const size = 200
const eventCount = 1_000_000

function connected(use: (connection: Connection) => Promise<void>): Promise<void> {
  return withConnection(targetWith(), use)
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** The first value of each row of a window. */
async function firstValues(source: DataSource, offset: number, limit = size): Promise<Value[]> {
  const { rows } = await source.fetch(offset, limit)
  return rows.map((row) => row[0] ?? null)
}

/**
 * The shortest of a few tries, since other programs share the machine. Each one gets a new source,
 * so that nothing is in its cache.
 */
async function measure(
  connection: Connection,
  sql: string,
  read: (source: DataSource) => Promise<unknown>,
): Promise<number> {
  let best = Number.POSITIVE_INFINITY
  for (let attempt = 0; attempt < 5; attempt++) {
    const source = await openDataSource(connection, sql)
    const start = performance.now()
    await read(source)
    best = Math.min(best, performance.now() - start)
    await source.close()
  }
  return best
}

test("is fast enough to scroll through a million rows", async () => {
  await connected(async (connection) => {
    let first = Number.POSITIVE_INFINITY
    for (let attempt = 0; attempt < 5; attempt++) {
      const start = performance.now()
      const source = await openDataSource(connection, events)
      assert.equal((await source.fetch(0, size)).rows.length, size)
      first = Math.min(first, performance.now() - start)
    }
    const middle = await measure(connection, events, (source) => source.fetch(500_000, size))
    // As `G` does, which does not know yet where the end is.
    const last = await measure(connection, events, async (source) => {
      const count = await source.countRows()
      const { rows } = await source.fetch(count - size, size)
      assert.equal(rows.length, size)
    })
    const sorted = "SELECT * FROM audit.events ORDER BY action"
    const sortedMiddle = await measure(connection, sorted, (source) => source.fetch(500_000, size))
    console.log(
      `audit.events: first window ${first.toFixed(1)} ms, at 500,000 ${middle.toFixed(1)} ms, ` +
        `count and last window ${last.toFixed(1)} ms, ` +
        `at 500,000 sorted without an index ${sortedMiddle.toFixed(1)} ms`,
    )
    assert.ok(first < timeLimit(150), `first window: ${first} ms`)
    assert.ok(middle < timeLimit(400), `middle: ${middle} ms`)
    assert.ok(last < timeLimit(800), `last window: ${last} ms`)
  })
})

test("keeps few rows while it reads a table from start to end", async () => {
  await connected(async (connection) => {
    const cache = new WindowCache()
    const step = 10_000
    const source = await openDataSource(connection, events, [], { windowSize: size }, cache)
    let most = 0
    let read = 0
    // Every window of the first 40,000 rows, then one in fifty: each costs what comes before it.
    for (let offset = 0; offset < eventCount; offset += offset < 40_000 ? size : step) {
      read += (await source.fetch(offset, size)).rows.length
      most = Math.max(most, cache.rows)
      assert.ok(cache.characters <= defaultCacheLimits.characters)
    }
    assert.equal(read, (200 + 96) * size)
    assert.equal(most, defaultCacheLimits.rows)
    same(await firstValues(source, eventCount, size), [])
  })
})

test("reads each row once, wherever the scan of another reader is", async () => {
  await connected(async (connection) => {
    const source = await openDataSource(connection, events)
    const start = await firstValues(source, 0)
    const middle = await firstValues(source, 500_000)
    const again = await openDataSource(connection, events)
    same(await firstValues(again, 0), start)
    same(await firstValues(again, 500_000), middle)
  })
})

test("keeps the order of a parallel plan, and of a sort with equal keys", async () => {
  await connected(async (connection) => {
    // So that the parallel plan is chosen whatever the machine.
    await connection.query("SET parallel_setup_cost TO 0; SET parallel_tuple_cost TO 0")
    const queries: [sql: string, params: Value[]][] = [
      ["SELECT id FROM audit.events WHERE entity_id < $1", ["200"]],
      ["SELECT id FROM audit.events ORDER BY action", []],
      ["SELECT id FROM audit.events WHERE entity_id < 200 ORDER BY action", []],
    ]
    for (const [sql, params] of queries) {
      const source = await openDataSource(connection, sql, params)
      const seen = new Set<Value>()
      for (let offset = 0; offset < 1600; offset += size) {
        for (const id of await firstValues(source, offset)) {
          seen.add(id)
        }
      }
      assert.equal(seen.size, 1600, sql)
    }
  })
})

test("reads a million rows once and in order, in pages of a bounded size", async () => {
  await connected(async (connection) => {
    const source = await openDataSource(connection, events)
    const first = await firstValues(source, 0)
    const deep = await firstValues(source, 700_000)
    const [seenFirst, seenDeep]: [Value[], Value[]] = [[], []]
    let read = 0
    let largest = 0
    const start = performance.now()
    await source.readAll(async (rows) => {
      let characters = 0
      for (const [index, row] of rows.entries()) {
        const at = read + index
        if (at < size) {
          seenFirst.push(row[0] ?? null)
        } else if (at >= 700_000 && at < 700_000 + size) {
          seenDeep.push(row[0] ?? null)
        }
        for (const value of row) {
          characters += value?.length ?? 0
        }
      }
      read += rows.length
      largest = Math.max(largest, characters)
    })
    console.log(`audit.events, whole: ${(performance.now() - start).toFixed(0)} ms`)
    assert.equal(read, eventCount)
    assert.ok(largest < 4 * 1024 * 1024, `A page of ${largest} characters`)
    same(seenFirst, first)
    same(seenDeep, deep)
    assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
  })
})

test("reading every row can be cancelled, by the caller and by the source", async () => {
  await connected(async (connection) => {
    for (const byCaller of [true, false]) {
      const source = await openDataSource(connection, events)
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
      assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
    }
    // The server has not found the first row yet.
    const slow = "SELECT id FROM audit.events WHERE id < 3 OR pg_sleep(0.01) IS NULL"
    const source = await openDataSource(connection, slow, [], { windowSize: 1 })
    const abort = new AbortController()
    const reading = errorOf(source.readAll(async () => {}, { signal: abort.signal }))
    await pause(200)
    const start = performance.now()
    abort.abort()
    assert.ok(isCancelled(await reading))
    assert.ok(performance.now() - start < timeLimit(1000))
  })
})

test("reading every row, given up or failed, keeps the transaction of the user", async () => {
  await connected(async (connection) => {
    await connection.query("BEGIN; CREATE TABLE unsaved AS SELECT 1 AS n")
    const source = await openDataSource(connection, events)
    const abort = new AbortController()
    const cancelled = source.readAll(async () => abort.abort(), { signal: abort.signal })
    assert.ok(isCancelled(await errorOf(cancelled)))
    const full = source.readAll(() => Promise.reject(new Error("The disk is full.")))
    assert.match(String(await errorOf(full)), /The disk is full\./)
    assert.equal(connection.transactionState, "in-transaction")
    assert.equal(await readValue(connection, "SELECT n FROM unsaved"), "1")
    await connection.query("ROLLBACK")
  })
})

test("every row is refused once the columns are others", async () => {
  await connected(async (connection) => {
    await connection.query("CREATE TABLE changing AS SELECT n FROM generate_series(1, 3) AS n")
    const source = await openDataSource(connection, "SELECT * FROM changing WHERE n < $1", ["3"])
    const seen: Value[] = []
    const take = async (rows: readonly (readonly Value[])[]) => {
      seen.push(...rows.map((row) => row[0] ?? null))
    }
    await source.readAll(take)
    same(seen, ["1", "2"])
    await connection.query("ALTER TABLE changing ADD COLUMN more int")
    assert.match(String(await errorOf(source.readAll(take))), /The columns of this result have/)
    same(seen, ["1", "2"])
    assert.equal(await readValue(connection, "SELECT count(*) FROM changing"), "3")
  })
})

/** Every row of a statement, as `readAll` gives them. */
async function everyRow(source: DataSource): Promise<Row[]> {
  const rows: Row[] = []
  await source.readAll(async (page) => {
    rows.push(...page)
  })
  return rows
}

test("COPY gives the same rows as a portal, for every type", async () => {
  await connected(async (connection) => {
    await connection.query(`
      CREATE TABLE hard (id int, t text, b bytea, words text[]);
      INSERT INTO hard VALUES
        (1, NULL, NULL, NULL),
        (2, '', '', '{}'),
        (3, E'a\\tb\\nc\\r\\nd\\be\\ff\\x0b', '\\x00ff0a5c', ARRAY[E'x\\ny', NULL, '']),
        (4, E'\\\\N', '\\x5c4e', ARRAY[E'\\\\N', 'NULL']),
        (5, E'\\\\.', '\\x5c2e', ARRAY[E'\\\\']),
        (6, E'\\ufeff日本 😀', '\\x', ARRAY['😀'])`)
    const statements = [
      "SELECT * FROM hard",
      "SELECT t FROM hard -- a comment without an end",
      "SELECT 1 AS n, 2 AS n, '' AS \"?\" ORDER BY 1;",
      "SELECT * FROM hard WHERE id < 0",
      // Without columns, there is nothing to copy.
      "SELECT FROM hard",
      "VALUES (1, NULL), (2, 'b')",
      "WITH q AS (SELECT * FROM hard) SELECT q, t FROM q ORDER BY id DESC",
      "TABLE type_samples",
      'TABLE "Odd Names"',
      "SELECT * FROM v_monthly_revenue",
      "SELECT * FROM products ORDER BY category",
    ]
    for (const sql of statements) {
      const source = await openDataSource(connection, sql, [], { windowSize: 1 })
      const copied = await everyRow(source)
      // A transaction that the user opened is not put at risk: its rows come from a portal.
      await connection.query("BEGIN")
      const paged = await everyRow(source)
      await connection.query("ROLLBACK")
      assert.equal(JSON.stringify(copied), JSON.stringify(paged), sql)
    }
  })
})

test("every row comes by COPY, unless there are parameters or an open transaction", async () => {
  await connected(async (connection) => {
    const pid = await readValue(connection, "SELECT pg_backend_pid()")
    const running = async (sql: string, params: Value[]): Promise<string> => {
      const source = await openDataSource(connection, sql, params)
      let seen = ""
      await source.readAll(async () => {
        seen ||= db.psql(`SELECT left(query, 6) FROM pg_stat_activity WHERE pid = ${pid}`)
      })
      return seen
    }
    assert.equal(await running("SELECT * FROM orders", []), "COPY (")
    assert.equal(await running("SELECT * FROM orders WHERE id > $1", ["5"]), "SELECT")
    await connection.query("BEGIN")
    assert.equal(await running("SELECT * FROM orders", []), "SELECT")
    await connection.query("ROLLBACK")
  })
})

test("a million rows are written as CSV in bounded memory", async () => {
  await connected(async (connection) => {
    const source = await openDataSource(connection, events)
    const writer = csvWriter(source.fields.map(({ name }) => name))
    const before = usedMemory()
    let most = before
    let rowCount = 0
    let bytes = 0
    let pages = 0
    await source.readAll(async (rows) => {
      let text = ""
      for (const row of rows) {
        text += writer.row(row)
      }
      bytes += Buffer.byteLength(text)
      rowCount += rows.length
      // The first page too: it would come once every row is here, if they were kept.
      if (pages % 20 === 0) {
        most = Math.max(most, usedMemory())
      }
      pages++
    })
    most = Math.max(most, usedMemory())
    const grown = most - before
    const size = bytes / 1024 / 1024
    console.log(`${size.toFixed(0)} MB of CSV, ${grown.toFixed(0)} MB of memory more`)
    assert.equal(rowCount, eventCount)
    assert.ok(grown < 40, `${grown} MB more for ${size} MB of CSV`)
  })
})

test("an error in the middle of every row is the one of the statement", async () => {
  await connected(async (connection) => {
    await connection.query("CREATE TABLE divided AS SELECT n FROM generate_series(1, 50000) AS n")
    const sql = "SELECT 1 / (40000 - n) FROM divided"
    const source = await openDataSource(connection, sql)
    let rows = 0
    const error = await pgErrorOf(
      source.readAll(async (page) => {
        rows += page.length
      }),
    )
    assert.equal(error.code, "22012")
    assert.ok(rows < 40_000, `${rows} rows`)
    assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
    // The place of an error is the one in the text of the user.
    const gone = await openDataSource(connection, "/* é😀 */ SELECT n FROM divided")
    await connection.query("DROP TABLE divided")
    const missing = await pgErrorOf(gone.readAll(async () => {}))
    assert.equal(missing.code, "42P01")
    assert.equal(missing.position, "/* é* */ SELECT n FROM d".length)
  })
})

test("estimates the count before it knows it", async () => {
  await connected(async (connection) => {
    const source = await openDataSource(connection, events)
    const order: string[] = []
    const count = source.countRows().then((rows) => {
      order.push("count")
      return rows
    })
    const estimate = await source.estimateCount()
    order.push("estimate")
    assert.ok(estimate !== null && Math.abs(estimate - eventCount) < eventCount / 10, `${estimate}`)
    assert.equal(await count, eventCount)
    same(order, ["estimate", "count"])
    const some = await openDataSource(connection, `${events.slice(0, -1)} WHERE id <= $1`, ["5000"])
    assert.equal(await some.countRows(), 5000)
  })
})

test("the count and a window can be cancelled, and the connection is usable afterwards", async () => {
  await connected(async (connection) => {
    // A row costs a millisecond, so the count takes minutes and a deep window seconds.
    const slow = "SELECT i, pg_sleep(0.001) FROM generate_series(1, 300000) i OFFSET 0"
    const source = await openDataSource(connection, slow, [], { windowSize: 5 })
    for (const ask of [
      (signal: AbortSignal) => errorOf(source.fetch(100_000, 5, { signal })),
      (signal: AbortSignal) =>
        openDataSource(connection, `SELECT * FROM (${slow}) s WHERE pg_sleep IS NOT NULL`, [], {
          windowSize: 5,
        }).then((filtered) => errorOf(filtered.countRows({ signal }))),
    ]) {
      const abort = new AbortController()
      const asked = ask(abort.signal)
      await pause(200)
      const start = performance.now()
      abort.abort()
      assert.ok(isCancelled(await asked))
      assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
      assert.ok(performance.now() - start < timeLimit(1000))
    }
    same(await firstValues(source, 0, 3), ["1", "2", "3"])
  })
})

test("giving up a window keeps the transaction of the user", async () => {
  await connected(async (connection) => {
    await connection.query("BEGIN; CREATE TEMP TABLE precious (id int)")
    const source = await openDataSource(
      connection,
      "SELECT i, pg_sleep(0.002) FROM generate_series(1, 1000) i",
      [],
      { windowSize: 5 },
    )
    const abort = new AbortController()
    const window = errorOf(source.fetch(100, 5, { signal: abort.signal }))
    await sent()
    abort.abort()
    assert.ok(isCancelled(await window))
    await connection.query("COMMIT")
    assert.equal(await readValue(connection, "SELECT count(*) FROM precious"), "0")
  })
})

test("a statement that writes runs exactly once", async () => {
  await connected(async (connection) => {
    await connection.query(`
      CREATE TABLE counters AS SELECT id, 0 AS hits FROM generate_series(1, 12000) id`)
    const update = "UPDATE counters SET hits = hits + 1 WHERE id <= $1 RETURNING hits"
    const source = await openDataSource(connection, update, ["700"])
    same([source.command, source.truncated], ["UPDATE 700", false])
    same(await firstValues(source, 0, 2), ["1", "1"])
    assert.equal((await source.fetch(600, size)).rows.length, 100)
    assert.equal(await source.countRows(), 700)
    assert.equal(await readValue(connection, "SELECT sum(hits) FROM counters"), "700")

    // It is not run again to show what was written since.
    source.refresh(([hits]) => (hits === "1" ? ["changed"] : null))
    assert.equal(await source.countRows(), 700)
    same(await firstValues(source, 0, 2), ["changed", "changed"])
    source.refresh(() => null)
    assert.equal(await source.countRows(), 0)
    assert.equal(await readValue(connection, "SELECT sum(hits) FROM counters"), "700")

    const all = await openDataSource(connection, update, ["12000"])
    same([all.command, all.truncated], ["UPDATE 12000", true])
    assert.equal(await all.countRows(), 10_000)
    assert.equal(await readValue(connection, "SELECT sum(hits) FROM counters"), "12700")

    const moved =
      "WITH gone AS (DELETE FROM counters WHERE id <= 5 RETURNING id) SELECT * FROM gone"
    assert.equal((await openDataSource(connection, moved)).command, "SELECT 5")
    assert.equal(await readValue(connection, "SELECT count(*) FROM counters"), "11995")

    await connection.query(`
      CREATE FUNCTION tell() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE NOTICE 'row %', NEW.id; RETURN NEW; END $$;
      CREATE TRIGGER told BEFORE UPDATE ON counters FOR EACH ROW EXECUTE FUNCTION tell()`)
    const told = await openDataSource(connection, update, ["7"])
    same(
      told.notices.map(({ message }) => message),
      ["row 6", "row 7"],
    )
    // Only the first ones are kept.
    assert.equal((await openDataSource(connection, update, ["2000"])).notices.length, 1000)

    const created = await openDataSource(connection, "CREATE TABLE nothing (id int)")
    same([created.command, created.fields.length], ["CREATE TABLE", 0])
    same((await created.fetch(0, 10)).rows, [])
  })
})

test("accepts any query, and gives the columns the server gives without windows", async () => {
  await connected(async (connection) => {
    for (const sql of [
      "SELECT * FROM orders",
      "TABLE customers",
      "VALUES (1, 'a'), (2, NULL)",
      "SELECT o.id, o.id, c.name, o.total * 2, NULL, 'text' FROM orders o JOIN customers c ON true",
      "WITH recent AS (SELECT * FROM orders WHERE id < 50) SELECT * FROM recent -- the end",
      "(SELECT id FROM orders) UNION ALL (SELECT id FROM customers)",
      "SELECT row(1, 2), pg_sleep(0), ARRAY[1], ctid FROM orders LIMIT 3",
      "SELECT * FROM type_samples",
      "SELECT",
    ]) {
      const source = await openDataSource(connection, sql)
      const plain = await connection.openPortal(sql, [])
      same(source.fields, plain.fields)
      const page = await plain.fetch(3)
      await plain.close()
      same((await source.fetch(0, size)).rows.slice(0, 3), page.rows)
      assert.equal(source.command, null)
    }
  })
})

test("tells an error as the server does without windows", async () => {
  await connected(async (connection) => {
    for (const sql of [
      "SELECT nope FROM orders",
      "-- é😀\nSELECT id FROM orders WHERE",
      "SELECT id FROM orders ORDER BY",
      "  SELECT id FROM nope;",
      "SELECT 1; SELECT 2",
      "SELCT 1",
    ]) {
      const expected = await pgErrorOf(connection.execute(sql, []))
      const error = await pgErrorOf(openDataSource(connection, sql))
      same([error.code, error.message], [expected.code, expected.message])
      assert.equal(error.position, expected.position, sql)
    }
    assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
  })
})

test("reads, counts and cancels on a read-only profile", async () => {
  await withConnection(targetWith({ readOnly: true }), async (connection) => {
    // So that a parallel plan is chosen, which only shows in the EXPLAIN.
    await connection.query("SET parallel_setup_cost TO 0")
    await connection.query("SET parallel_tuple_cost TO 0")
    const queries: [sql: string, params: Value[], count: number][] = [
      [events, [], eventCount],
      ["SELECT id FROM audit.events WHERE id <= $1", ["5000"], 5000],
      ["SELECT id FROM audit.events WHERE id <= 5000 ORDER BY action", [], 5000],
    ]
    for (const [sql, params, count] of queries) {
      const source = await openDataSource(connection, sql, params)
      const seen = new Set<Value>()
      for (let offset = 0; offset < 1000; offset += size) {
        for (const id of await firstValues(source, offset)) {
          seen.add(id)
        }
      }
      assert.equal(seen.size, 1000, sql)
      const estimate = await source.estimateCount()
      assert.ok(estimate !== null && Math.abs(estimate - count) < count / 2, `${sql}: ${estimate}`)
      assert.equal(await source.countRows(), count, sql)
      assert.equal(connection.transactionState, "idle")
    }

    // Each statement is in a transaction of ours, which does not prevent stopping it.
    const slow = "SELECT i, pg_sleep(0.001) FROM generate_series(1, 300000) i OFFSET 0"
    const source = await openDataSource(connection, slow, [], { windowSize: 5 })
    const abort = new AbortController()
    const window = errorOf(source.fetch(100_000, 5, { signal: abort.signal }))
    await pause(200)
    const start = performance.now()
    abort.abort()
    assert.ok(isCancelled(await window))
    assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
    assert.ok(performance.now() - start < timeLimit(1000))

    const shown = await openDataSource(connection, "SHOW transaction_read_only")
    same([shown.command, (await firstValues(shown, 0))[0]], ["SHOW", "on"])
    const write = "UPDATE orders SET total = 0 RETURNING id"
    assert.equal((await pgErrorOf(openDataSource(connection, write))).code, "25006")
    const wrong = await pgErrorOf(openDataSource(connection, "SELECT nope FROM orders"))
    same([wrong.code, wrong.position], ["42703", 8])
    assert.equal(connection.transactionState, "idle")
  })
})

test("goes on in the same order after a reconnection", async () => {
  const target = targetWith()
  const connection = await openConnection(target, target.user, patient)
  try {
    const source = await openDataSource(connection, events)
    const expected = await firstValues(source, 1000)
    const pid = await readValue(connection, "SELECT pg_backend_pid()")
    await connected(async (other) => {
      // Leaves the shared position of the table in its middle.
      await other.query("SET synchronize_seqscans TO on")
      await other.query("SELECT * FROM audit.events OFFSET 500000 LIMIT 1")
      assert.equal(await readValue(other, `SELECT pg_terminate_backend(${pid}, 5000)`), "t")
    })
    // Another size, so that it does not come from the cache.
    same((await firstValues(source, 1000, size + 1)).slice(0, size), expected)
    assert.notEqual(await readValue(connection, "SELECT pg_backend_pid()"), pid)
    assert.equal(await source.countRows(), eventCount)
  } finally {
    await connection.close()
  }
})

test("the data service applies changes, which show when the statement is opened again", async () => {
  await connected(async (connection) => {
    const data = createDataService(createCatalogService())
    const sql = "SELECT total FROM orders WHERE id = 1042"
    const [from = null] = await firstValues(await data.open(connection, sql), 0)
    const result = await data.apply(connection, [
      {
        kind: "update",
        id: "1",
        relation: { schema: "public", name: "orders" },
        key: [{ column: "id", value: "1042" }],
        edits: [{ column: "total", from, to: { kind: "value", value: "12.34" } }],
      },
    ])
    assert.equal(result.ok, true)
    same(await firstValues(await data.open(connection, sql), 0), ["12.34"])
  })
})

test("changes are applied with the catalog they were reviewed with, without reading another", async () => {
  await connected(async (connection) => {
    const catalog = createCatalogService()
    const { relations, foreignKeys } = await catalog.snapshot(connection)
    catalog.snapshot = () => assert.fail("The catalog was read.")
    const result = await createDataService(catalog).apply(
      connection,
      [
        {
          kind: "update",
          id: "1",
          relation: { schema: "public", name: "orders" },
          key: [{ column: "id", value: "1043" }],
          edits: [{ column: "total", from: null, to: { kind: "value", value: "1" } }],
        },
      ],
      { catalog: { relations, foreignKeys } },
    )
    // The total was not NULL: the statement was sent, and refused.
    assert.equal(result.ok, false)
  })
})

// At the end: a trigger adds an event for each order that changes, and tests above count the events.
test("changes applied while every row is read come after the last one", async () => {
  await connected(async (connection) => {
    const data = createDataService(createCatalogService())
    const before =
      (await readValue(connection, "SELECT total FROM orders WHERE id = 20000")) ?? null
    const change: Change = {
      kind: "update",
      id: "1",
      relation: { schema: "public", name: "orders" },
      key: [{ column: "id", value: "20000" }],
      edits: [{ column: "total", from: before, to: { kind: "value", value: "43.21" } }],
    }
    const source = await openDataSource(connection, "SELECT id, total FROM orders ORDER BY id")
    const applying: Promise<ApplyResult>[] = []
    const totals: Value[] = []
    await source.readAll(async (rows) => {
      if (applying.length === 0) {
        applying.push(data.apply(connection, [change]))
      }
      totals.push(...rows.map((row) => row[1] ?? null))
    })
    assert.equal(totals.length, 20_000)
    assert.equal(totals.at(-1), before)
    const [result] = await Promise.all(applying)
    assert.equal(result?.ok, true)

    source.refresh(() => null)
    totals.length = 0
    await source.readAll(async (rows) => {
      totals.push(...rows.map((row) => row[1] ?? null))
    })
    assert.equal(totals.length, 20_000)
    assert.equal(totals.at(-1), "43.21")
  })
})
