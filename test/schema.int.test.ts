// The schema panel on a copy of the seed, through the real connection and catalog.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createTestApp } from "tui"
import { createFakeServices } from "../src/core/fakes/index.ts"
import type { Profile, Services } from "../src/core/index.ts"
import { createCatalogService } from "../src/engines/postgresql/catalog.ts"
import { createConnectionService } from "../src/pg/service.ts"
import { createApp } from "../src/ui/app.ts"
import { createTestDatabase } from "./helpers/db.ts"

const db = createTestDatabase()

/** Opens the interface and connects it to the seed. Only the files and the keychain are fakes. */
async function openSeed() {
  const url = new URL(db.url())
  const fakes = createFakeServices()
  const [sample] = fakes.config.profiles.items
  assert.ok(sample)
  const profile: Profile = {
    ...sample,
    host: url.hostname,
    port: Number(url.port),
    database: db.name,
    user: decodeURIComponent(url.username),
  }
  fakes.config.profiles.items = [profile]
  fakes.secrets.fallback = { password: decodeURIComponent(url.password), source: "environment" }
  const services: Services = {
    ...fakes,
    connections: { ...createConnectionService(), openTunnel: async () => null },
    catalog: createCatalogService(),
  }
  const app = createApp(services, "dark", await services.config.settings())
  const terminal = createTestApp({ columns: 160, rows: 50, view: app.view, keys: app.keys })
  app.start({ redraw: () => terminal.frame.redraw(), stop: () => {}, lend: (work) => work() })
  const settle = async () => {
    do {
      await app.idle()
      terminal.settle()
    } while (app.busy())
  }
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      terminal.press(key)
    }
    await settle()
  }
  await settle()
  await press("enter", "g", "2")
  assert.deepEqual(app.state.notifications, [])
  assert.deepEqual(app.state.dialogs, [])
  return {
    app,
    terminal,
    press,
    /** The rows of the panel, without the counts, which are estimates. */
    rows: () => {
      const at = terminal.find("2 Schema")
      assert.ok(at)
      const shown = terminal.screen().slice(at.y + 1)
      const end = shown.findIndex((line) => line.startsWith("╰"))
      return shown
        .slice(0, end)
        .map((line) => line.slice(2, line.indexOf("│", 1)).replace(/ {2,}\S+ *$| +$/, ""))
        .filter((line) => line !== "")
    },
    finish: async () => {
      app.detach()
      await app.idle()
    },
  }
}

const seedTree = [
  "▾ public",
  "  t Odd Names",
  "  t customers",
  "  m mv_product_sales",
  "  t newsletter_signups",
  "  t order_items",
  "  t order_line_returns",
  "  t order_lines",
  "  t orders",
  "  t products",
  "  t type_samples",
  "  v v_monthly_revenue",
  "▾ audit",
  "  t events",
]

test("lists every relation of the seed under its schema, and opens one", async (t) => {
  const ui = await openSeed()
  t.after(ui.finish)
  assert.deepEqual(ui.rows(), seedTree)
  assert.match(ui.terminal.screen().join("\n"), /t events +1\.0M/)
  ui.terminal.press("/")
  ui.terminal.type("event")
  await ui.press("enter", "enter")
  assert.equal(ui.app.state.editor.vim.buffer.text, "SELECT * FROM audit.events;")
  assert.match(ui.terminal.screen().join("\n"), /SELECT \* FROM audit\.events;/)
})

test("a refresh shows a table created by another program", async (t) => {
  const ui = await openSeed()
  t.after(ui.finish)
  db.psql("CREATE TABLE audit.imports (id bigint)")
  await ui.press("j")
  assert.deepEqual(ui.rows(), seedTree)
  await ui.press("R")
  assert.deepEqual(ui.rows(), [...seedTree, "  t imports"])
})
