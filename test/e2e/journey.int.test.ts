// A day at the shop: browse the orders, change some, check them with a query.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"
import type { TestInterface } from "../helpers/interface.ts"
import {
  contentOf,
  createShop,
  mainText,
  openFromSchema,
  runCommand,
  scenarioLimit,
  screenSizes,
  statusLine,
  writeSql,
} from "../helpers/scenario.ts"

const orders = { schema: "public", name: "orders" }

/** An order as the grid shows it. */
interface ShownOrder {
  /** `~` when it has a queued edit, `-` when it is to be deleted, or a space. */
  readonly mark: string
  readonly id: string
  readonly status: string
  readonly total: string
}

/** The orders on the screen, from top to bottom. */
function shownOrders(ui: TestInterface): ShownOrder[] {
  const row = /│ ([ ~+-]) ◻ +(\d+) +\d+ → +(\w+) +([\d.]+) /g
  return [...ui.screen().matchAll(row)].map(([, mark = "", id = "", status = "", total = ""]) => ({
    mark,
    id,
    status,
    total,
  }))
}

/** What must stay the same in the tables that the journey writes to. */
function untouched(...ids: string[]): string {
  const others = (table: string, key: string) =>
    `SELECT count(*), sum(hashtextextended(t::text, 0)) FROM ${table} AS t WHERE ${key} NOT IN (${ids.join(", ")})`
  return [
    others("public.orders", "id"),
    others("public.order_items", "order_id"),
    others("public.order_lines", "order_id"),
    "SELECT count(*), sum(hashtextextended(t::text, 0)) FROM audit.events AS t WHERE id <= 1000000",
  ].join(";\n")
}

for (const { columns, rows } of screenSizes) {
  describe(`the journey at ${columns}x${rows}`, () => {
    const { db, project } = createShop({ readOnly: false })

    test("leaves the expected rows", { timeout: scenarioLimit }, async (t) => {
      const seed = contentOf(db)
      const ui = await project.open({ columns, rows })
      t.after(ui.finish)
      const { queue } = ui.app.state

      // Connect.
      assert.match(ui.screen(), /○ shop/)
      assert.match(statusLine(ui), /not connected/)
      await ui.press("enter")
      assert.match(ui.screen(), /● shop/)

      // Browse to the orders.
      await openFromSchema(ui, "orders")
      assert.match(mainText(ui), /SELECT \* FROM public\.orders;/)
      assert.match(statusLine(ui), /shop › public\.orders/)
      const [first, second] = shownOrders(ui)
      assert.deepEqual([first?.status, second?.status], ["shipped", "paid"])

      // Keep the paid ones, from the cell of the second, with the largest totals first.
      await ui.press("j", "2", "l", "f")
      await ui.press("l", "s")
      await ui.press("s")
      assert.match(mainText(ui), /WHERE status = 'paid' 2 ORDER BY total DESC;/)
      const sorted = shownOrders(ui)
      const totals = db.psql(
        `SELECT total FROM orders WHERE status = 'paid' ORDER BY total DESC LIMIT ${sorted.length}`,
      )
      assert.ok(sorted.length >= 8, ui.screen())
      assert.deepEqual(
        sorted.map(({ total }) => total),
        totals.split("\n"),
      )
      assert.ok(sorted.every(({ status }) => status === "paid"))

      // Refund the first one, which only queues the edit.
      const [edited, deleted] = sorted
      assert.ok(edited !== undefined && deleted !== undefined)
      await ui.press("h", "i", "ctrl+u")
      ui.terminal.type("refunded")
      await ui.press("enter")
      assert.deepEqual(shownOrders(ui)[0], {
        mark: "~",
        id: edited.id,
        status: "refunded",
        total: edited.total,
      })

      // Add an order and delete the second one. No key does either yet: TSQL-73 brings them.
      queue.insert(orders, [
        { column: "customer_id", to: { kind: "value", value: "17" } },
        { column: "status", to: { kind: "value", value: "paid" } },
        { column: "total", to: { kind: "value", value: "9999.99" } },
      ])
      queue.delete(
        { kind: "stored", relation: orders, key: [{ column: "id", value: deleted.id }] },
        [{ column: "status", value: deleted.status }],
      )

      // Review: every statement is there, and nothing is written yet.
      await ui.press("g", "3")
      assert.match(ui.screen(), /3 Changes \(3\)/)
      await ui.press("a")
      assert.match(ui.screen(), /Review 3 changes/)
      assert.match(ui.screen(), /UPDATE public\.orders/)
      await ui.press("G")
      assert.match(ui.screen(), /DELETE FROM public\.orders/)
      assert.match(ui.screen(), /COMMIT;/)
      assert.deepEqual(contentOf(db), seed)

      // Apply.
      const others = untouched(edited.id, deleted.id, "20001")
      const before = db.psql(others)
      await ui.press("enter")
      assert.match(statusLine(ui), /3 changes applied\./)
      assert.match(ui.screen(), /Nothing queued/)
      // The rows were read again: the new one has the largest total, and two are no longer here.
      const applied = shownOrders(ui)
      assert.deepEqual(applied[0], { mark: " ", id: "20001", status: "paid", total: "9999.99" })
      assert.ok(!applied.some(({ id }) => id === edited.id || id === deleted.id), ui.screen())

      // Check the three with a query of our own.
      const query = [
        "select o.id, o.status, o.total, c.country",
        "from public.orders o",
        "join public.customers c on c.id = o.customer_id",
        `where o.id in (${edited.id}, ${deleted.id}, 20001)`,
        "order by o.id",
      ].join("\n")
      await writeSql(ui, query)
      await ui.press("enter")
      const answer = [...ui.screen().matchAll(/ ◻ +(\d+) +(\w+) +([\d.]+) +([A-Z]{2}) /g)]
      const country = (id: string) =>
        db.psql(
          `SELECT country FROM customers WHERE id = (SELECT customer_id FROM orders WHERE id = ${id})`,
        )
      assert.deepEqual(
        answer.map((row) => row.slice(1)),
        [
          [edited.id, "refunded", edited.total, country(edited.id)],
          ["20001", "paid", "9999.99", country("20001")],
        ],
      )

      // Export its rows, as the server itself would write them.
      const file = join(project.directory, "orders.csv")
      await runCommand(ui, `export csv ${file}`)
      assert.match(ui.app.state.notifications.at(-1)?.message ?? "", /^Exported 2 rows to /)
      const exported = db.psql(`COPY (${query}) TO STDOUT WITH (FORMAT csv, HEADER)`)
      assert.equal(readFileSync(file, "utf8").trimEnd().replaceAll("\r\n", "\n"), exported)

      // What is left in the database: the three changes, what the triggers and the foreign keys do
      // with them, and nothing else.
      assert.equal(db.psql(others), before)
      assert.equal(
        db.psql("SELECT id, customer_id, status, total, currency FROM orders WHERE id > 20000"),
        "20001|17|paid|9999.99|EUR",
      )
      assert.equal(
        db.psql(`SELECT status, total FROM orders WHERE id IN (${edited.id}, ${deleted.id})`),
        `refunded|${edited.total}`,
      )
      assert.equal(db.psql(`SELECT count(*) FROM order_items WHERE order_id = ${deleted.id}`), "0")
      assert.equal(
        db.psql("SELECT action, entity_id FROM audit.events WHERE id > 1000000 ORDER BY id"),
        `order.update|${edited.id}\norder.insert|20001\norder.delete|${deleted.id}`,
      )
      const written = /^(public\.(orders|order_items|order_lines|orders_id_seq)|audit\.)/
      const elsewhere = (content: string[]) => content.filter((line) => !written.test(line))
      assert.deepEqual(elsewhere(contentOf(db)), elsewhere(seed))
      assert.deepEqual(queue.changes, [])
    })
  })
}
