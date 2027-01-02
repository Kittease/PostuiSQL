// A table of a million rows and an import of a hundred thousand, which must be fast and keep little in
// memory on MySQL and on MariaDB.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { auditOf } from "../../../scripts/mysql.ts"
import type { DevelopmentServer } from "../../../scripts/servers.ts"
import {
  type Connection,
  type DataSource,
  isCancelled,
  type Row,
  type Value,
} from "../../../src/core/index.ts"
import { createMariadbDriver } from "../../../src/engines/mariadb/mariadb.driver.ts"
import { createMysqlDriver } from "../../../src/engines/mysql/mysql.driver.ts"
import { errorOf, readValue, same, sent } from "../../helpers/connection.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { usedMemory } from "../../helpers/memory.ts"
import { timeLimit } from "../../helpers/speed.ts"
import { engineFor } from "./subject.ts"

const size = 200
const eventCount = 1_000_000

/** The budget of `docs/spec.md` for a table of a million rows, from its name to its last row. */
const lastRowMs = 200

/** How often a time is measured: the best one tells what the server can do, whatever else runs. */
const tries = 10

/** In MB. A million rows take more. */
const memoryLimit = 200

/** Declares the tests of a development server. Call it once, at the top of a file. */
export function checkRows(server: DevelopmentServer): void {
  const isMariaDb = server.engine === "mariadb"
  const engine = engineFor(isMariaDb)
  const driver = isMariaDb ? createMariadbDriver() : createMysqlDriver()

  const connected = async (url: string, use: (connection: Connection) => Promise<void>) => {
    const { target, password } = engine.profile.readUrl(url)
    const connection = await driver.connections.connect(target, password?.reveal() ?? null)
    try {
      await use(connection)
    } finally {
      await connection.close()
    }
  }

  const idsAt = async (source: DataSource, offset: number): Promise<readonly Value[]> => {
    const { rows } = await source.fetch(offset, size)
    return rows.map((row) => row[0] ?? null)
  }

  describe("a million rows", () => {
    const db = createDatabaseOn(server)
    const events = `${auditOf(db.name)}.events`

    // Nearly all of this time is the server's, which takes several times longer on a small machine
    // whose other tests read a million rows too. So we are compared with the server itself, asked for
    // the same count and the same rows without our windows, which find the keys first. Where it needs
    // less than the budget, as on a machine that is not loaded, this is stricter than the budget.
    test("open and give their last one sooner than the server asked for it directly", async () => {
      await connected(db.url, async (connection) => {
        let best = Number.POSITIVE_INFINITY
        let direct = Number.POSITIVE_INFINITY
        let opening = Number.POSITIVE_INFINITY
        // In turns, so that what else runs on the machine slows both.
        for (let count = 0; count < tries; count++) {
          const asked = performance.now()
          await connection.query(`SELECT count(*) FROM ${events}`)
          await connection.query(
            `SELECT * FROM ${events} ORDER BY id LIMIT ${size} OFFSET ${eventCount - size}`,
          )
          direct = Math.min(direct, performance.now() - asked)
          const start = performance.now()
          const source = await driver.data.open(connection, `SELECT * FROM ${events}`, [], {
            windowSize: size,
          })
          opening = Math.min(opening, performance.now() - start)
          const total = await source.countRows()
          const ids = await idsAt(source, total - size)
          best = Math.min(best, performance.now() - start)
          same([total, ids.length, ids.at(-1) ?? null], [eventCount, size, String(eventCount)])
          await source.close()
        }
        const times =
          `last row in ${best.toFixed(0)} ms, ${opening.toFixed(0)} ms of it to open, ` +
          `and ${direct.toFixed(0)} ms when the server is asked directly`
        console.log(`${process.platform}, ${engine.name}: ${times}`)
        assert.ok(best < Math.max(timeLimit(lastRowMs), direct), `over the budget: ${times}`)
        assert.ok(best < direct, times)
      })
    })

    test("are exported in the order of their windows, in little memory", async () => {
      await connected(db.url, async (connection) => {
        // A sort that a key completes, and no sort.
        for (const sql of [`SELECT * FROM ${events}`, `SELECT * FROM ${events} ORDER BY action`]) {
          const source = await driver.data.open(connection, sql, [], { windowSize: size })
          const expected = new Map<number, Value>()
          for (const from of [0, 700_000, eventCount - size]) {
            for (const [index, id] of (await idsAt(source, from)).entries()) {
              expected.set(from + index, id)
            }
          }
          let agreeing = 0
          let read = 0
          let most = 0
          let pages = 0
          const start = performance.now()
          await source.readAll(async (rows) => {
            for (const [index, row] of rows.entries()) {
              if (expected.has(read + index) && expected.get(read + index) === row[0]) {
                agreeing++
              }
            }
            read += rows.length
            if (pages % 20 === 0) {
              most = Math.max(most, usedMemory())
            }
            pages++
          })
          most = Math.max(most, usedMemory())
          const took = (performance.now() - start).toFixed(0)
          console.log(`${engine.name}: ${sql} whole in ${took} ms, ${most.toFixed(0)} MB`)
          same([read, agreeing], [eventCount, 3 * size])
          assert.ok(most < memoryLimit, `${most} MB`)
          await source.close()
        }
      })
    })

    test("are not awaited when the user gives a window up", async () => {
      await connected(db.url, async (connection) => {
        const sql = `SELECT * FROM ${events} ORDER BY actor`
        const source = await driver.data.open(connection, sql, [], { windowSize: size })
        const controller = new AbortController()
        const given = errorOf(source.fetch(eventCount - size, size, { signal: controller.signal }))
        await sent()
        controller.abort()
        assert.ok(isCancelled(await given))
        assert.equal((await idsAt(source, 0)).length, size)
        await source.close()
      })
    })

    test("a hundred thousand are imported without another copy of them", async () => {
      const rowCount = 100_000
      await connected(db.url, async (connection) => {
        await connection.query(
          "CREATE TABLE imported (id INT PRIMARY KEY, label VARCHAR(40), amount DECIMAL(10,2))",
        )
        const { relations } = await driver.catalog.refresh(connection)
        const relation = relations.find((one) => one.schema === db.name && one.name === "imported")
        assert.ok(relation !== undefined)
        const rows = Array.from({ length: rowCount }, (_, index): Row => {
          const id = String(index + 1)
          return [id, `label of the row ${id}`, `${id}.25`]
        })
        const before = usedMemory()
        let most = 0
        let steps = 0
        const start = performance.now()
        const result = await driver.data.importRows(
          connection,
          { relation, columns: relation.columns, rows },
          {
            onProgress: () => {
              if (steps % 20 === 0) {
                most = Math.max(most, usedMemory() - before)
              }
              steps++
            },
          },
        )
        const took = (performance.now() - start).toFixed(0)
        console.log(`${engine.name}: import in ${took} ms, ${most.toFixed(0)} MB more`)
        same(result, { ok: true, count: rowCount })
        assert.ok(steps >= rowCount / 500)
        assert.ok(most < memoryLimit, `${most} MB`)
        const sql = "SELECT concat(count(*), ' ', sum(id), ' ', sum(amount)) FROM imported"
        assert.equal(await readValue(connection, sql), "100000 5000050000 5000075000.00")
      })
    })
  })
}
