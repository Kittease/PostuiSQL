// What the development files of SQLite must give to the tests of their engine: the shop of the other
// engines, with the same rows, in files that do not disturb each other.
import assert from "node:assert/strict"
import { after, describe, test } from "node:test"
import { temporaryName } from "../../../scripts/database.ts"
import { sqliteServer as server } from "../../../scripts/sqlite.ts"
import { createDatabaseOn } from "../../helpers/db.ts"

/** Drops databases after the tests. */
function dropLater(names: readonly string[]): void {
  after(() => {
    for (const name of names) {
      server.drop(name)
    }
  })
}

describe("the seed", () => {
  const db = createDatabaseOn(server)

  // These numbers are those of PostgreSQL too: see seed/03-data.sql.
  test("has the rows of the shop", () => {
    for (const [sql, expected] of [
      [
        "SELECT count(*), CAST(round(sum(total)) AS INTEGER), sum(id * customer_id) FROM orders",
        "20000|18228500|200493960000",
      ],
      [
        `SELECT count(*), CAST(round(sum(line_total)) AS INTEGER), sum(id * order_id)
         FROM order_items`,
        "50000|18228500|16667416635000",
      ],
      [
        `SELECT count(*), sum(entity_id), count(actor), count(payload), max(happened_at)
         FROM events`,
        "1000000|10000500000|909091|100000|2026-12-25 19:06:40",
      ],
      [
        "SELECT count(*), min(month), max(month), sum(orders) FROM v_monthly_revenue",
        "12|2026-01|2026-12|12500",
      ],
      [
        "SELECT external_id, name, country, tags, birth_date FROM customers WHERE id = 3",
        '58b905bf-1e05-55ce-2c8b-3912192cd7a9|Grace Turing|GB|["needs, care", "said \\"hi\\""]|1950-01-28',
      ],
      [
        `SELECT name, price, price_with_tax, handling_time, lower(hex(thumbnail))
         FROM products WHERE id = 1`,
        "Headphones 1|46.99|56.39|25:30:00|89504e470d0a1a0aac70f3e2ecd6144451ae407535f90524",
      ],
    ] as const) {
      assert.equal(db.run(sql), expected, sql)
    }
  })

  test("is a file that SQLite finds sound", () => {
    assert.equal(db.run("PRAGMA integrity_check; PRAGMA foreign_key_check"), "ok")
  })

  test("has values of every class, whatever the type of their column", () => {
    assert.equal(
      db.run(`SELECT label, typeof(an_integer), typeof(a_numeric), typeof(a_date), typeof(an_any)
              FROM type_samples ORDER BY id`),
      [
        "typical|integer|real|text|text",
        "null|null|null|null|null",
        "empty|integer|integer|text|text",
        "largest|integer|integer|text|integer",
        "smallest|integer|real|text|real",
        "another class|text|blob|integer|blob",
      ].join("\n"),
    )
    assert.equal(db.run('SELECT * FROM "Odd Names" WHERE "Id" = 1'), '1|first|a b|say "hi"|août')
  })

  test("writes to the events when an order changes", () => {
    const before = db.run("SELECT updated_at FROM orders WHERE id = 1")
    db.run("UPDATE orders SET status = 'refunded' WHERE id = 1")
    assert.notEqual(db.run("SELECT updated_at FROM orders WHERE id = 1"), before)
    assert.equal(
      db.run("SELECT action, entity_id FROM events WHERE id > 1000000"),
      "order.update|1",
    )
  })

  test("is strict where the table says so", () => {
    assert.throws(() => db.run("INSERT INTO strict_samples (an_int) VALUES ('a')"), /cannot store/)
    assert.throws(() => db.run("DELETE FROM customers WHERE id = 18"), /FOREIGN KEY constraint/)
  })
})

describe("the files", () => {
  test("do not disturb each other", () => {
    const changed = temporaryName()
    const other = temporaryName()
    dropLater([changed, other])
    server.clone(changed)
    server.clone(other)
    server.run(changed, "DELETE FROM newsletter_signups")
    assert.equal(server.run(other, "SELECT count(*) FROM newsletter_signups"), "100")
    server.drop(changed)
    assert.deepEqual([server.exists(changed), server.exists(other)], [false, true])
  })

  test("are never created by mistake", () => {
    const name = temporaryName()
    assert.throws(() => server.run(name, "SELECT 1"), /There is no file/)
    assert.equal(server.exists(name), false)
  })

  test("are cleaned up when they were left for more than an hour", () => {
    const seconds = Math.floor(Date.now() / 1000) - 3700
    const stale = `test_${seconds}_${crypto.randomUUID().slice(0, 8)}`
    const recent = temporaryName()
    dropLater([stale, recent])
    for (const name of [stale, recent]) {
      server.clone(name)
    }
    server.clean()
    assert.deepEqual([server.exists(stale), server.exists(recent)], [false, true])
  })
})
