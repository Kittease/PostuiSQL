// Types `:import` in the interface, on the real services: a file on the disk and a copy of the seed.
import assert from "node:assert/strict"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { createTestApp } from "tui"
import { createFakeServices } from "../src/core/fakes/index.ts"
import type { Services } from "../src/core/index.ts"
import { createServices } from "../src/services.ts"
import { createApp } from "../src/ui/app.ts"
import { openTable } from "../src/ui/open-table.ts"
import { connectionsTo } from "./helpers/connection.ts"
import { createTestDatabase } from "./helpers/db.ts"

const db = createTestDatabase()
const { targetWith } = connectionsTo(db)
const directory = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
after(() => rmSync(directory, { recursive: true, force: true }))

/** The services of the interface, without the profiles and the keychain of whoever runs the test. */
function services(): Services {
  const real = createServices({ projectDir: directory, warn: assert.fail })
  const { config, secrets } = createFakeServices()
  const { connections, catalog, data, clipboard, externalEditor, clock, files } = real
  return { connections, catalog, data, config, secrets, clipboard, externalEditor, clock, files }
}

/** Opens `public.orders` and types `:import` with that file, up to the preview. */
async function previewOf(text: string) {
  const file = join(directory, "orders.csv")
  writeFileSync(file, text)
  const real = services()
  const app = createApp(real, "dark", await real.config.settings())
  const terminal = createTestApp({ columns: 160, rows: 50, view: app.view, keys: app.keys })
  app.start({ redraw: () => terminal.frame.redraw(), stop: () => {}, lend: (work) => work() })
  await app.idle()
  // The password of each role of the development server is its name.
  const target = targetWith()
  app.state.session.connection = await real.connections.connect(target, target.user)
  await openTable(app, { schema: "public", name: "orders" })
  terminal.press(":")
  terminal.type(`import ${file}`)
  terminal.press("enter")
  const settle = async () => {
    await app.idle()
    terminal.settle()
  }
  await settle()
  return {
    app,
    screen: () => terminal.screen().join("\n"),
    enter: async () => {
      terminal.press("enter")
      await settle()
    },
    finish: async () => {
      app.detach()
      await app.idle()
    },
  }
}

const countOrders = () => Number(db.psql("SELECT count(*) FROM public.orders"))

/** A file of 10,000 orders, where one line can be replaced. */
function orders(replaced = 0, line = ""): string {
  const lines = ["customer_id,status,total,currency"]
  for (let row = 1; row <= 10_000; row++) {
    lines.push(row === replaced ? line : `${(row % 50) + 1},paid,${row}.50,EUR`)
  }
  return lines.join("\n")
}

test("the rows are written once the user has seen the preview", async () => {
  const ui = await previewOf(orders())
  try {
    const before = countOrders()
    assert.match(ui.screen(), /10,000 rows of orders\.csv will be added to public\.orders\./)
    assert.match(ui.screen(), /total +1\.50 +2\.50/)
    await ui.enter()
    // After the message that `openTable` leaves.
    assert.equal(
      ui.app.state.notifications.at(-1)?.message,
      "10,000 rows imported into public.orders.",
    )
    assert.equal(countOrders(), before + 10_000)
  } finally {
    await ui.finish()
  }
})

test("a value refused at row 7,000 is reported, and nothing is written", async () => {
  const ui = await previewOf(orders(7000, "1,paid,twelve,EUR"))
  try {
    const before = countOrders()
    await ui.enter()
    assert.match(ui.screen(), /Import failed/)
    assert.match(ui.screen(), /Row 7,000, column total: /)
    assert.equal(countOrders(), before)
  } finally {
    await ui.finish()
  }
})
