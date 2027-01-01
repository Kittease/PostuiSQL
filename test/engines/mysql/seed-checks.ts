// What the development servers of MySQL and MariaDB must give to the tests of their engine: the same
// shop, with the same rows, in databases that do not disturb each other.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { after, describe, test } from "node:test"
import { temporaryName } from "../../../scripts/database.ts"
import { auditOf } from "../../../scripts/mysql.ts"
import type { DevelopmentServer } from "../../../scripts/servers.ts"
import { createDatabaseOn } from "../../helpers/db.ts"

/** Waits without leaving the test, as the client of the server does. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Starts a session that reads a table in a transaction and stays there, and waits for it. */
function openTransaction(server: DevelopmentServer, database: string): void {
  const client = server.service ?? ""
  const sql = "BEGIN; SELECT count(*) FROM products; SELECT sleep(600)"
  // Not destructured: scriptc cannot.
  const started = spawnSync(
    "docker",
    [
      ...["compose", "exec", "--detach", "-e", "MYSQL_PWD=postuisql", client],
      ...[client, "--user=postuisql", `--database=${database}`, `--execute=${sql}`],
    ],
    { encoding: "utf8" },
  )
  assert.equal(started.status, 0, started.stderr)
  const sleeping = `SELECT count(*) FROM information_schema.processlist
    WHERE db = '${database}' AND info LIKE 'SELECT sleep%'`
  const end = Date.now() + 60_000
  while (server.run(database, sleeping) !== "1") {
    assert.ok(Date.now() < end, "The session did not start.")
    pause(50)
  }
}

/** Declares the tests of a development server. Call it once, at the top of a file. */
export function checkSeed(server: DevelopmentServer): void {
  describe("the seed", () => {
    const db = createDatabaseOn(server)
    const audit = auditOf(db.name)

    // These numbers are those of PostgreSQL too: see seed/03-data.sql.
    test("has the rows of the shop", () => {
      const totals = [
        [
          "SELECT count(*), sum(total), sum(id * customer_id) FROM orders",
          "20000|18228500.00|200493960000",
        ],
        [
          "SELECT count(*), sum(line_total), sum(id * order_id) FROM order_items",
          "50000|18228500.00|16667416635000",
        ],
        [
          `SELECT count(*), sum(entity_id), count(actor), count(payload), max(happened_at)
           FROM ${audit}.events`,
          "1000000|10000500000|909091|100000|2026-12-25 19:06:40",
        ],
        [
          "SELECT count(*), min(month), max(month), sum(orders) FROM v_monthly_revenue",
          "12|2026-01|2026-12|12500",
        ],
      ]
      for (const [sql = "", expected] of totals) {
        assert.equal(db.run(sql), expected, sql)
      }
    })

    test("has the same values in MySQL and in MariaDB", () => {
      const sums = [
        [
          `SELECT sum(crc32(concat_ws('|', id, external_id, email, name, country, vip, tags,
             coalesce(preferences, '-'), coalesce(birth_date, '-'), created_at, updated_at)))
           FROM customers`,
          "4280050239473",
        ],
        [
          `SELECT sum(crc32(concat_ws('|', id, status, total, currency, details,
             coalesce(shipped_at, '-'), created_at, updated_at)))
           FROM orders`,
          "42624613229667",
        ],
      ]
      for (const [sql = "", expected] of sums) {
        assert.equal(db.run(sql), expected, sql)
      }
    })

    test("has values that are hard to show", () => {
      assert.equal(
        db.run("SELECT * FROM `Odd Names` ORDER BY `Id`"),
        '1|first|a b|say "hi"|say `hi`|août\n2|second||||; DROP TABLE x; --',
      )
      assert.equal(
        db.run("SELECT label, a_date, an_unsigned_bigint FROM type_samples ORDER BY id"),
        [
          "typical|2026-02-28|9000",
          "null||",
          "empty|1970-01-01|0",
          "largest|9999-12-31|18446744073709551615",
          "smallest|1000-01-01|0",
          "zero dates|0000-00-00|",
          "partial dates|2026-00-00|",
        ].join("\n"),
      )
      assert.equal(db.run("SELECT 'NULL', NULL, '<a> & \"b\"'"), 'NULL||<a> & "b"')
    })

    test("writes to the events of its own copy when an order changes", () => {
      const before = db.run("SELECT updated_at FROM orders WHERE id = 1")
      db.run("UPDATE orders SET status = 'refunded' WHERE id = 1")
      assert.notEqual(db.run("SELECT updated_at FROM orders WHERE id = 1"), before)
      assert.equal(
        db.run(`SELECT action, entity_id FROM ${audit}.events WHERE id > 1000000`),
        "order.update|1",
      )
    })

    test("is strict again once it is loaded", () => {
      assert.throws(
        () => db.run("INSERT INTO type_samples (id, label, a_tinyint) VALUES (9, 'bad', 1000)"),
        /Out of range/,
      )
      assert.throws(() => db.run("DELETE FROM customers WHERE id = 18"), /foreign key constraint/)
    })

    test("has an account that can only read", () => {
      const grants = db.run("SHOW GRANTS FOR readonly")
      assert.match(grants, /GRANT SELECT, SHOW VIEW ON \*\.\*/)
      assert.doesNotMatch(grants, /INSERT|UPDATE|DELETE|ALL PRIVILEGES/)
    })
  })

  describe("the copies", () => {
    test("do not disturb each other, and go with their events", () => {
      const names = [temporaryName(), temporaryName()] as const
      after(() =>
        names.forEach((name) => {
          server.drop(name)
        }),
      )
      for (const name of names) {
        server.clone(name)
      }
      const [changed, other] = names
      server.run(changed, "DELETE FROM newsletter_signups")
      assert.equal(server.run(other, "SELECT count(*) FROM newsletter_signups"), "100")
      server.drop(changed)
      assert.deepEqual([changed, auditOf(changed)].map(server.exists), [false, false])
      assert.deepEqual([other, auditOf(other)].map(server.exists), [true, true])
    })

    test("are dropped even while a transaction uses them", () => {
      const name = temporaryName()
      after(() => server.drop(name))
      server.clone(name)
      openTransaction(server, name)
      server.drop(name)
      assert.equal(server.exists(name), false)
    })

    test("are cleaned up when they were left for more than an hour", () => {
      const seconds = Math.floor(Date.now() / 1000) - 3700
      const stale = `test_${seconds}_${crypto.randomUUID().slice(0, 8)}`
      const recent = temporaryName()
      after(() =>
        [stale, recent].forEach((name) => {
          server.drop(name)
        }),
      )
      for (const name of [stale, auditOf(stale), recent]) {
        server.run("information_schema", `CREATE DATABASE ${name}`)
      }
      server.clean()
      assert.deepEqual([stale, auditOf(stale), recent].map(server.exists), [false, false, true])
    })
  })
}
