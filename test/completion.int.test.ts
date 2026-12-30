// Completes names in the SQL editor with the catalog of a real server: a copy of the seed.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { createTestApp } from "tui"
import { defaultSettings, type Profile, targetOf } from "../src/core/index.ts"
import { createServices } from "../src/services.ts"
import { createApp } from "../src/ui/app.ts"
import { shownPopup } from "../src/ui/editor/completion.ts"
import { showConnection } from "../src/ui/session.ts"
import { createTestDatabase } from "./helpers/db.ts"

const db = createTestDatabase()
const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
after(() => rmSync(directory, { recursive: true, force: true }))
mkdirSync(join(directory, ".postuisql"))

const { hostname, port } = new URL(db.url())
const profile: Profile = {
  scope: "repo",
  name: "seed",
  host: hostname,
  port: Number(port),
  database: db.name,
  user: "readonly",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: true,
}

test("offers the relations of the seed after FROM, and the columns of `orders` after `o.`", async (t) => {
  const services = createServices({ projectDir: directory, warn: assert.fail })
  const app = createApp(services, "dark", { value: defaultSettings, problems: [] })
  const terminal = createTestApp({ columns: 80, rows: 24, view: app.view, keys: app.keys })
  app.start({ redraw: () => terminal.frame.redraw(), stop: () => {}, lend: (work) => work() })
  t.after(async () => {
    app.detach()
    await app.idle()
  })
  showConnection(app, profile, await services.connections.connect(targetOf(profile), "readonly"))
  for (const key of ["g", "5", "i"]) {
    terminal.press(key)
  }
  const type = async (text: string) => {
    terminal.type(text)
    await app.idle()
    terminal.settle()
  }
  const suggestions = () => shownPopup(app.state)?.suggestions ?? []

  await type("select * from ")
  const relations = suggestions().map(({ label }) => label)
  for (const name of ["customers", "orders", "audit.events"]) {
    assert.ok(relations.includes(name), `${name} is not in ${relations.join(", ")}`)
  }

  await type("orders o where o.")
  const expected = db
    .psql(
      "SELECT attname, format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = 'public.orders'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum",
    )
    .split("\n")
  assert.ok(expected.includes("total|numeric(10,2)"))
  assert.deepEqual(
    suggestions().map(({ label, detail }) => `${label}|${detail}`),
    expected,
  )
  assert.match(terminal.screen().join("\n"), /│ C total +numeric\(10,2\) +│/)

  await type("tot")
  terminal.press("tab")
  assert.equal(app.state.editor.vim.buffer.text, "select * from orders o where o.total")
})
