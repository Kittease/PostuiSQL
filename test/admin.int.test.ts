// `:sizes`, `:roles` and `:grants` on a copy of the seed, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"
import { runCommand, screenSizes } from "./helpers/scenario.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const profile = (name: string, readOnly: boolean) =>
  `[profiles.${name}]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\nread_only = ${readOnly}\n`
const project = createTestProject(profile("a-writer", false) + profile("b-reader", true))
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

const columnsOf = ({ app }: TestInterface) =>
  app.state.run.results.at(-1)?.fields.map(({ name }) => name) ?? []
const messages = ({ app }: TestInterface) => app.state.notifications.map(({ message }) => message)

for (const size of screenSizes) {
  for (const readOnly of [false, true]) {
    const kind = readOnly ? "a read-only profile" : "a profile that can write"
    test(`they show their rows on ${kind}, at ${size.columns}x${size.rows}`, async (t) => {
      const ui = await project.open(size)
      t.after(ui.finish)
      await ui.press(...(readOnly ? ["j", "enter"] : ["enter"]))
      const { state } = ui.app
      assert.equal(state.profile?.readOnly, readOnly)
      for (const [line, name, column, row] of [
        ["sizes", "sizes", "estimated_rows", /audit +events +\d+\.\d/],
        ["sizes indexes", "sizes 2", "table", /audit +events_\w+/],
        ["sizes databases", "sizes 3", "total_bytes", /\d+\.\d/],
        ["roles", "roles", "name", /postuisql/],
        ["grants", "grants", "privilege", /PUBLIC/],
      ] as const) {
        await runCommand(ui, line)
        assert.deepEqual(messages(ui), [], line)
        assert.deepEqual(state.open, { kind: "query", title: name })
        assert.equal(state.focus, "results")
        assert.ok(columnsOf(ui).includes(column), line)
        assert.match(ui.screen(), row)
        // The cells of system tables cannot be changed.
        await ui.press("i")
        assert.equal(state.cellEditor, null, line)
        state.notifications = []
      }
    })
  }

  test(`the chart of :sizes has the tables of the seed, at ${size.columns}x${size.rows}`, async (t) => {
    const ui = await project.open(size)
    t.after(ui.finish)
    await ui.press("enter")
    await runCommand(ui, "sizes")
    while (ui.app.state.tab !== "chart") {
      await ui.press("]")
    }
    await ui.settle()
    const data = ui.app.state.chart.drawn?.data
    assert.equal(data?.categories[0], "events")
    assert.match(ui.screen(), /■ events +\d/)
    assert.match(ui.screen(), /█/)
  })
}

test("in a transaction of the user, they run in it and leave it open", async (t) => {
  const ui = await project.open()
  t.after(ui.finish)
  await ui.press("enter")
  const { connection } = ui.app.state.session
  assert.ok(connection !== null)
  await connection.query("BEGIN; CREATE TABLE only_here (id int PRIMARY KEY)")
  await runCommand(ui, "sizes indexes")
  await ui.press("G")
  assert.equal(connection.transactionState, "in-transaction")
  assert.match(ui.screen(), /only_here_pkey/)
  await connection.query("ROLLBACK")
})
