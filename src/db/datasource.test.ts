// How windows are asked for, shared and given up, on a connection that answers when told to.

import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Connection, RequestOptions, TransactionState } from "../core/connection.ts"
import type { DataSource, OpenOptions } from "../core/datasource.ts"
import { isCancelled, PgError, RefusedError } from "../core/errors.ts"
import { computedField, createFakeServices } from "../core/fakes/index.ts"
import type { ResultSet, Row, Value } from "../core/result.ts"
import { openDataSource } from "../engines/postgresql/datasource.ts"
import { maxKeptRows } from "./datasource.ts"
import { WindowCache } from "./window-cache.ts"

/** A statement of 1,000 rows, each with its own index, seen through `execute` only. */
class ScriptedConnection {
  transactionState: TransactionState = "idle"
  /** What was sent, shortened: `0+10` for the 10 rows from the first one, `count`, `explain`. */
  readonly sent: string[] = []
  readonly texts: string[] = []
  /** What the server was asked to cancel, in the same form. */
  readonly cancelled: string[] = []
  /** The types of the nodes of each plan, from the top. */
  plan = ["Limit", "Seq Scan"]
  rowCount = 1000
  failure: Error | null = null
  #paused: (() => void)[] | null = null

  pause(): void {
    this.#paused = []
  }

  resume(): void {
    const answers = this.#paused ?? []
    this.#paused = null
    for (const answer of answers) {
      answer()
    }
  }

  execute(sql: string, _params: readonly Value[], options: RequestOptions): Promise<ResultSet> {
    const [, limit = "0", offset = "0"] = /LIMIT (\d+) OFFSET (\d+)$/.exec(sql) ?? []
    const name = sql.startsWith("EXPLAIN")
      ? "explain"
      : sql.includes("count(*)")
        ? "count"
        : `${offset}+${limit}`
    this.sent.push(name)
    this.texts.push(sql)
    const failure = this.failure
    this.failure = null
    return new Promise((resolve, reject) => {
      options.signal?.addEventListener("abort", () => {
        this.cancelled.push(name)
        reject(new PgError({ severity: "ERROR", code: "57014", message: "cancelled" }))
      })
      const answer = () =>
        failure === null ? resolve(result(this.#rows(name, +offset, +limit))) : reject(failure)
      if (this.#paused === null) {
        answer()
      } else {
        this.#paused.push(answer)
      }
    })
  }

  #rows(name: string, offset: number, limit: number): Row[] {
    if (name === "count") {
      return [[String(this.rowCount)]]
    }
    if (name === "explain") {
      const plan = this.plan.reduceRight<object[]>(
        (below, type, depth) => [
          {
            "Node Type": type,
            "Startup Cost": 0,
            "Total Cost": 1,
            "Plan Rows": depth === 0 ? 10 : 990,
            Plans: below,
          },
        ],
        [],
      )
      return [[JSON.stringify([{ Plan: plan[0] }])]]
    }
    const length = Math.max(0, Math.min(limit, this.rowCount - offset))
    return Array.from({ length }, (_, index) => [String(offset + index)])
  }
}

function result(rows: readonly Row[]): ResultSet {
  const fields = [computedField("n", 20)]
  return { fields, rows, command: `SELECT ${rows.length}`, rowCount: rows.length, notices: [] }
}

function open(
  connection: ScriptedConnection,
  options: OpenOptions = {},
  cache?: WindowCache,
): Promise<DataSource> {
  const { windowSize = 10, signal } = options
  const statement = "SELECT n FROM numbers;"
  return openDataSource(
    connection as unknown as Connection,
    statement,
    [],
    { windowSize, signal },
    cache,
  )
}

/** The first and the last value of a window, and how many there are. */
async function read(source: DataSource, offset: number, limit: number): Promise<string> {
  const window = await source.fetch(offset, limit)
  assert.equal(window.offset, offset)
  return `${window.rows[0]?.[0]}-${window.rows.at(-1)?.[0]} (${window.rows.length})`
}

/** Lets what does not wait for the server go on. */
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve)
  })
}

describe("windows", () => {
  test("are read once while they are kept", async () => {
    const connection = new ScriptedConnection()
    const source = await open(connection)
    assert.equal(source.sql, "SELECT n FROM numbers;")
    assert.equal(source.command, null)
    assert.equal(source.truncated, false)
    assert.equal(source.fields[0]?.name, "n")
    assert.equal(await read(source, 0, 10), "0-9 (10)")
    assert.equal(await read(source, 2, 3), "2-4 (3)")
    assert.equal(await read(source, 20, 10), "20-29 (10)")
    assert.equal(await read(source, 20, 10), "20-29 (10)")
    assert.deepEqual(connection.sent, ["0+10", "explain", "20+10"])
  })

  test("are read again once dropped", async () => {
    const connection = new ScriptedConnection()
    const cache = new WindowCache({ rows: 20, characters: 1000 })
    const source = await open(connection, {}, cache)
    await source.fetch(10, 10)
    await source.fetch(20, 10)
    assert.equal(cache.rows, 20)
    await source.fetch(0, 10)
    assert.deepEqual(connection.sent, ["0+10", "explain", "10+10", "20+10", "0+10"])
  })

  test("are read and counted again once rows were written", async () => {
    const connection = new ScriptedConnection()
    const source = await open(connection)
    await source.fetch(10, 10)
    assert.equal(await source.countRows(), 1000)
    connection.rowCount = 15
    source.refresh(() => null)
    assert.equal(await read(source, 10, 10), "10-14 (5)")
    assert.equal(await read(source, 0, 10), "0-9 (10)")
    assert.equal(await source.countRows(), 15)
    assert.deepEqual(connection.sent, ["0+10", "explain", "10+10", "count", "10+10", "0+10"])
  })

  test("of a short result need a single request, count included", async () => {
    const connection = new ScriptedConnection()
    connection.rowCount = 7
    const source = await open(connection)
    assert.equal(await read(source, 0, 10), "0-6 (7)")
    assert.deepEqual((await source.fetch(50, 10)).rows, [])
    assert.equal(await source.estimateCount(), 7)
    assert.equal(await source.countRows(), 7)
    assert.deepEqual(connection.sent, ["0+10"])
  })

  test("share the requests on their way", async () => {
    const connection = new ScriptedConnection()
    const source = await open(connection)
    connection.pause()
    const windows = [read(source, 20, 10), read(source, 20, 10), read(source, 25, 5)]
    await settle()
    connection.resume()
    assert.deepEqual(await Promise.all(windows), ["20-29 (10)", "20-29 (10)", "25-29 (5)"])
    assert.deepEqual(connection.sent.slice(2), ["20+10"])
  })

  test("that failed are asked again", async () => {
    const connection = new ScriptedConnection()
    const source = await open(connection)
    connection.failure = new Error("Lost.")
    await assert.rejects(source.fetch(20, 10), /Lost/)
    assert.equal(await read(source, 20, 10), "20-29 (10)")
  })

  test("must be whole numbers", async () => {
    const connection = new ScriptedConnection()
    const source = await open(connection)
    for (const [offset, limit] of [
      [-1, 10],
      [0, 0],
      [0.5, 1],
      [0, Number.NaN],
      [2 ** 60, 1],
    ] as const) {
      await assert.rejects(source.fetch(offset, limit), RefusedError)
    }
    await assert.rejects(open(connection, { windowSize: 0 }), RefusedError)
  })
})

describe("giving up", () => {
  test("a window scrolled past stops it, and those that wait are never sent", async () => {
    const connection = new ScriptedConnection()
    const source = await open(connection)
    connection.pause()
    const abort = new AbortController()
    const { signal } = abort
    const passed = [100, 200, 300].map((offset) => source.fetch(offset, 10, { signal }))
    const wanted = read(source, 400, 10)
    await settle()
    abort.abort()
    for (const window of passed) {
      await assert.rejects(window, isCancelled)
    }
    await settle()
    connection.resume()
    assert.equal(await wanted, "400-409 (10)")
    assert.deepEqual(connection.sent.slice(2), ["100+10", "400+10"])
    assert.deepEqual(connection.cancelled, ["100+10"])
    await assert.rejects(source.fetch(0, 10, { signal }), isCancelled)
  })

  test("a shared window only stops it when nobody wants it", async () => {
    const connection = new ScriptedConnection()
    const source = await open(connection)
    connection.pause()
    const aborts = [new AbortController(), new AbortController()]
    const windows = aborts.map(({ signal }) => source.fetch(100, 10, { signal }))
    await settle()
    aborts[0]?.abort()
    await assert.rejects(windows[0] ?? Promise.resolve(), isCancelled)
    assert.deepEqual(connection.cancelled, [])
    aborts[1]?.abort()
    await assert.rejects(windows[1] ?? Promise.resolve(), isCancelled)
    assert.deepEqual(connection.cancelled, ["100+10"])
  })

  test("does not break the transaction of the user", async () => {
    const connection = new ScriptedConnection()
    connection.transactionState = "in-transaction"
    const source = await open(connection)
    connection.pause()
    const abort = new AbortController()
    const { signal } = abort
    const window = source.fetch(100, 10, { signal })
    const count = source.countRows({ signal })
    await settle()
    abort.abort()
    await assert.rejects(window, isCancelled)
    await assert.rejects(count, isCancelled)
    connection.resume()
    assert.equal(await read(source, 200, 10), "200-209 (10)")
    assert.deepEqual(connection.sent.slice(2), ["100+10", "200+10"])
    assert.deepEqual(connection.cancelled, [])
  })

  test("a count lets the next request go on", async () => {
    const connection = new ScriptedConnection()
    const source = await open(connection)
    connection.pause()
    const abort = new AbortController()
    const count = source.countRows({ signal: abort.signal })
    await settle()
    abort.abort()
    await assert.rejects(count, isCancelled)
    assert.deepEqual(connection.cancelled, ["count"])
    connection.resume()
    assert.equal(await source.countRows(), 1000)
  })

  test("the source stops everything and frees the rows", async () => {
    const connection = new ScriptedConnection()
    const cache = new WindowCache()
    const source = await open(connection, {}, cache)
    connection.pause()
    const calls = [source.fetch(100, 10), source.fetch(200, 10), source.countRows()]
    await settle()
    await source.close()
    for (const call of calls) {
      await assert.rejects(call, isCancelled)
    }
    assert.deepEqual(connection.cancelled, ["100+10"])
    assert.equal(cache.rows, 0)
    for (const call of [source.fetch(0, 10), source.countRows(), source.estimateCount()]) {
      await assert.rejects(call, { problem: "closed" })
    }
  })
})

describe("the order of the rows", () => {
  const cases: readonly (readonly [string, string[], string[], RegExp])[] = [
    ["a plain read", ["Limit", "Seq Scan"], ["0+10", "explain", "10+10"], /^WITH postuisql_serial/],
    [
      "a parallel plan",
      ["Limit", "Gather", "Seq Scan"],
      ["0+10", "explain", "0+10", "10+10"],
      /^WITH postuisql_serial/,
    ],
    [
      "a sort",
      ["Limit", "Incremental Sort", "Index Scan"],
      ["0+10", "explain", "0+10", "10+10"],
      /^WITH postuisql_serial[\s\S]*LIMIT 9223372036854775807\) AS q LIMIT 10 OFFSET 10$/,
    ],
  ]
  for (const [name, plan, sent, text] of cases) {
    test(`stays the same after ${name}`, async () => {
      const connection = new ScriptedConnection()
      connection.plan = plan
      const source = await open(connection)
      await source.fetch(0, 10)
      await source.fetch(10, 10)
      assert.deepEqual(connection.sent, sent)
      assert.match(connection.texts.at(-1) ?? "", text)
      assert.equal(await source.estimateCount(), 990)
    })
  }
})

describe("errors", () => {
  test("are placed in the text of the user", async () => {
    const sql = "-- é😀\n  SELECT nope FROM numbers;"
    const before = "SELECT * FROM (\n".length
    const cases = [
      [before + 8, "42703", "no such column", "no such column", 16],
      [before + 26, "42601", 'syntax error at or near ")"', "syntax error at end of input", 33],
      [null, "22012", "division by zero", "division by zero", null],
    ] as const
    for (const [position, code, message, shown, place] of cases) {
      const connection = new ScriptedConnection()
      connection.failure = new PgError({ severity: "ERROR", code, message, position, hint: "?" })
      await assert.rejects(openDataSource(connection as unknown as Connection, sql), {
        code,
        message: shown,
        position: place,
        hint: "?",
      })
    }
  })
})

describe("a statement that cannot be read in windows", () => {
  async function run(count: number) {
    const services = createFakeServices()
    const target = {
      host: "localhost",
      port: 5432,
      database: "shop",
      user: "postgres",
      sslMode: "prefer",
      sslRootCert: null,
      readOnly: false,
    } as const
    const connection = await services.connections.connect(target, null)
    const sql = "UPDATE orders SET total = 0 RETURNING id"
    const rows = Array.from({ length: count }, (_, index) => [String(index)])
    const fields = [computedField("id", 20)]
    services.shop.respond(sql, { fields, rows, command: `UPDATE ${count}` })
    const source = await openDataSource(connection, sql)
    return { source, statements: services.connections.current?.statements ?? [] }
  }

  test("runs once, and its rows are kept", async () => {
    const { source, statements } = await run(1200)
    assert.deepEqual([source.command, source.truncated], ["UPDATE 1200", false])
    assert.equal(await read(source, 990, 50), "990-1039 (50)")
    assert.equal(await read(source, 1190, 50), "1190-1199 (10)")
    assert.equal(await source.estimateCount(), 1200)
    assert.equal(await source.countRows(), 1200)
    assert.equal(statements.length, 1)
    await source.close()
    await assert.rejects(source.fetch(0, 10), { problem: "closed" })
  })

  test("gives every row it kept without running again", async () => {
    const { source, statements } = await run(1200)
    const seen: (string | null | undefined)[] = []
    await source.readAll(async (rows) => {
      seen.push(...rows.map(([id]) => id))
    })
    assert.deepEqual([seen.length, seen[0], seen.at(-1)], [1200, "0", "1199"])
    assert.equal(statements.length, 1)
    const abort = new AbortController()
    const reading = source.readAll(async () => abort.abort(), { signal: abort.signal })
    await assert.rejects(reading, isCancelled)
    // What was written since is given, without the rows that were deleted.
    source.refresh(([id]) => (id === "7" ? ["changed"] : null))
    seen.length = 0
    await source.readAll(async (rows) => {
      seen.push(...rows.map(([id]) => id))
    })
    assert.deepEqual([seen, statements.length], [["changed"], 1])
    await source.close()
    await assert.rejects(
      source.readAll(async () => {}),
      { problem: "closed" },
    )
  })

  test("keeps a part of its rows when there are too many", async () => {
    const { source, statements } = await run(maxKeptRows + 1)
    assert.deepEqual([source.command, source.truncated], [`UPDATE ${maxKeptRows + 1}`, true])
    assert.equal(await source.countRows(), maxKeptRows)
    assert.equal(statements.length, 1)
  })
})
