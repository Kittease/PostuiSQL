// A day at the shop: browse the orders, change some, check them with a query, look at the revenue.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"
import { bufferTitles } from "../../src/ui/buffers/titles.ts"
import type { TestInterface } from "../helpers/interface.ts"
import {
  contentOf,
  createShop,
  keepAfter,
  mainText,
  openFromSchema,
  runCommand,
  scenarioLimit,
  screenSizes,
  statusLine,
  writeSql,
} from "../helpers/scenario.ts"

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

/** Replaces the value of a cell that was just opened, or of the next one. */
async function fillCell(ui: TestInterface, text: string, end: "enter" | "tab"): Promise<void> {
  await ui.press("ctrl+u")
  ui.terminal.type(text)
  await ui.press(end)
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

      // Leave out the oldest ones, with the filter builder.
      await keepAfter(ui, "1000")
      assert.match(mainText(ui), /WHERE status = 'paid' 2 AND id > 1000 3 ORDER BY total DESC;/)
      const sorted = shownOrders(ui)
      const totals = db.psql(
        `SELECT total FROM orders WHERE status = 'paid' AND id > 1000 ORDER BY total DESC LIMIT ${sorted.length}`,
      )
      assert.ok(sorted.length >= 8, ui.screen())
      assert.deepEqual(
        sorted.map(({ total }) => total),
        totals.split("\n"),
      )
      assert.ok(sorted.every(({ id, status }) => status === "paid" && Number(id) > 1000))
      const [edited, deleted, copied] = sorted
      assert.ok(edited !== undefined && deleted !== undefined && copied !== undefined)

      // Who placed the first one? Go to the customer, then back to the order.
      const customer = db.psql(`SELECT customer_id FROM orders WHERE id = ${edited.id}`)
      await ui.press("h", "h", "g", "d")
      assert.match(statusLine(ui), /shop › public\.customers/)
      assert.match(mainText(ui), new RegExp(`WHERE id = ${customer};`))
      assert.match(ui.screen(), new RegExp(` ◻ +${customer} +[0-9a-f]{8}-`))
      await ui.press("ctrl+o")
      assert.match(statusLine(ui), /shop › public\.orders/)
      assert.deepEqual(shownOrders(ui), sorted)

      // Refund the first one, which only queues the edit. The status comes from the suggestions.
      await ui.press("l", "i", "ctrl+u")
      ui.terminal.type("ref")
      assert.match(ui.screen(), /│ refunded │/)
      await ui.press("enter")
      assert.deepEqual(shownOrders(ui)[0], {
        mark: "~",
        id: edited.id,
        status: "refunded",
        total: edited.total,
      })

      // Say why in its details, which are JSON.
      await ui.press("3", "l", "E")
      assert.match(ui.screen(), /─ details · jsonb ─/)
      await ui.press("j", "c", "c")
      ui.terminal.type('"gift": true,')
      ui.terminal.press("enter")
      ui.terminal.type('"note": "Broken on arrival",')
      await ui.press("escape")
      await runCommand(ui, "w")
      assert.doesNotMatch(ui.screen(), /─ details · jsonb/)
      assert.equal(queue.changes.length, 1)

      // Add an order above it, delete the second one, and paste a copy of the third one.
      await ui.press("o", "0", "l", "i")
      await fillCell(ui, "17", "tab")
      await fillCell(ui, "paid", "tab")
      await fillCell(ui, "9999.99", "enter")
      await ui.press("j", "j", "d", "d")
      assert.deepEqual(
        shownOrders(ui)
          .slice(0, 2)
          .map(({ mark, id }) => [mark, id]),
        [
          ["~", edited.id],
          ["-", deleted.id],
        ],
      )
      await ui.press("j", "y", "y")
      const row = `SELECT * FROM orders WHERE id = ${copied.id}`
      assert.equal(
        ui.clipboard.text.trimEnd(),
        db.psql(`COPY (${row}) TO STDOUT WITH (FORMAT csv, DELIMITER E'\\t', HEADER)`),
      )
      assert.match(statusLine(ui), /Copied 1 row\./)
      await ui.press("escape", "p")

      // Review: every statement is there, and nothing is written yet.
      await ui.press("g", "3")
      assert.match(ui.screen(), /3 Changes \(4\)/)
      await ui.press("a")
      assert.match(ui.screen(), /Review 4 changes/)
      assert.match(ui.screen(), /UPDATE public\.orders/)
      await ui.press("G")
      assert.match(ui.screen(), /INSERT INTO public\.orders/)
      assert.match(ui.screen(), /COMMIT;/)
      assert.deepEqual(contentOf(db), seed)

      // Apply.
      const others = untouched(edited.id, deleted.id, "20001", "20002")
      const editedDetails = db.psql(
        `SELECT details || '{"gift": true, "note": "Broken on arrival"}' FROM orders WHERE id = ${edited.id}`,
      )
      const before = db.psql(others)
      await ui.press("enter")
      assert.match(statusLine(ui), /4 changes applied\./)
      assert.match(ui.screen(), /Nothing queued/)
      // The rows were read again: the new one has the largest total, and two are no longer here.
      const applied = shownOrders(ui)
      assert.deepEqual(applied[0], { mark: " ", id: "20001", status: "paid", total: "9999.99" })
      assert.ok(!applied.some(({ id }) => id === edited.id || id === deleted.id), ui.screen())

      // Check them with a query of our own, in a buffer of its own.
      const query = [
        "select o.id, o.status, o.total, c.country",
        "from public.orders o",
        "join public.customers c on c.id = o.customer_id",
        `where o.id in (${edited.id}, ${deleted.id}, 20001, 20002)`,
        "order by o.id",
      ].join("\n")
      await runCommand(ui, "new")
      await writeSql(ui, query)
      assert.deepEqual(bufferTitles(ui.app.state), ["orders [+]", "customers [+]", "scratch [+]"])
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
          ["20002", "paid", copied.total, country(copied.id)],
        ],
      )
      // The orders are the next buffer, as they were left.
      await ui.press("g", "t")
      assert.match(statusLine(ui), /shop › public\.orders/)
      assert.deepEqual(shownOrders(ui), applied)
      await ui.press("ctrl+o")
      assert.equal(ui.app.state.editor.vim.buffer.text, query)

      // Export its rows, as the server itself would write them.
      const file = join(project.directory, "orders.csv")
      await runCommand(ui, `export csv ${file}`)
      assert.match(ui.app.state.notifications.at(-1)?.message ?? "", /^Exported 3 rows to /)
      const exported = db.psql(`COPY (${query}) TO STDOUT WITH (FORMAT csv, HEADER)`)
      assert.equal(readFileSync(file, "utf8").trimEnd().replaceAll("\r\n", "\n"), exported)

      // See how the server reads the two tables.
      await runCommand(ui, "explain")
      const nodes = ui.app.state.explain.list.items.map(({ label }) => label)
      assert.ok(
        nodes.some((label) => / on orders o$/.test(label)),
        nodes.join("\n"),
      )
      assert.ok(
        nodes.some((label) => / on customers c$/.test(label)),
        nodes.join("\n"),
      )
      assert.match(mainText(ui), /Nested Loop|Hash Join|Merge Join/)

      // Open the saved query of the revenue, whose chart has the changes.
      await ui.press("g", "4", "/")
      ui.terminal.type("revenue")
      await ui.press("enter", "enter")
      const months = db.psql("SELECT month, revenue FROM v_monthly_revenue ORDER BY month")
      const bars = months.split("\n").map((line) => line.split("|"))
      assert.match(mainText(ui), new RegExp(`bar · ${bars.length} rows`))
      assert.match(mainText(ui), /█/)
      const chart = ui.app.state.chart.drawn?.data
      assert.deepEqual(
        chart?.categories.map((month, index) => [month, chart.series[0]?.values[index]]),
        bars.map(([month, revenue]) => [month, Number(revenue)]),
      )

      // What is left in the database: the four changes, what the triggers and the foreign keys do
      // with them, and nothing else.
      assert.equal(db.psql(others), before)
      assert.equal(
        db.psql(
          "SELECT id, customer_id, status, total, currency FROM orders WHERE id > 20000 ORDER BY id",
        ),
        [
          "20001|17|paid|9999.99|EUR",
          db.psql(
            `SELECT 20002, customer_id, status, total, currency FROM orders WHERE id = ${copied.id}`,
          ),
        ].join("\n"),
      )
      const content = (id: string) =>
        db.psql(`SELECT to_jsonb(o) - 'id' - 'updated_at' FROM orders AS o WHERE id = ${id}`)
      assert.equal(content("20002"), content(copied.id))
      assert.equal(db.psql(`SELECT details FROM orders WHERE id = ${edited.id}`), editedDetails)
      assert.equal(
        db.psql(`SELECT status, total FROM orders WHERE id IN (${edited.id}, ${deleted.id})`),
        `refunded|${edited.total}`,
      )
      assert.equal(db.psql(`SELECT count(*) FROM order_items WHERE order_id = ${deleted.id}`), "0")
      assert.equal(
        db.psql("SELECT action, entity_id FROM audit.events WHERE id > 1000000 ORDER BY id"),
        `order.update|${edited.id}\norder.insert|20001\norder.delete|${deleted.id}\norder.insert|20002`,
      )
      const written = /^(public\.(orders|order_items|order_lines|orders_id_seq)|audit\.)/
      const elsewhere = (content: string[]) => content.filter((line) => !written.test(line))
      assert.deepEqual(elsewhere(contentOf(db)), elsewhere(seed))
      assert.deepEqual(queue.changes, [])
    })
  })
}
