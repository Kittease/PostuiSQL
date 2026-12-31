// A domain over an enum, which the seed does not have: its labels are suggested in a cell, because
// the server says that a result has the enum itself, and a parameter of the domain is typed.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import { focusPanel, openObject } from "../src/ui/actions.ts"
import { openedDialog } from "../src/ui/components/dialog.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
db.psql(`
  CREATE TYPE mood AS ENUM ('good', 'bad');
  CREATE DOMAIN my_mood AS mood;
  CREATE DOMAIN last_mood AS my_mood;
  CREATE TABLE days (id integer PRIMARY KEY, mood last_mood, size numeric(10,2)[]);
  INSERT INTO days VALUES (1, 'good', '{1.5}');
`)
const { hostname, port } = new URL(db.url())
const project = createTestProject(
  `[profiles.days]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\n`,
)
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

/** The interface after a statement was run. */
async function openRows(sql: string): Promise<TestInterface> {
  const ui = await project.open({ columns: 160, rows: 50 })
  await ui.press("enter")
  const { state } = ui.app
  openObject(state, { kind: "query", title: "scratch" }, sql)
  focusPanel(state, "sql")
  state.editor.vim.moveTo(state.editor.vim.buffer.positionAt(sql.length - 1))
  await ui.press("enter")
  return ui
}

test("a cell suggests the labels of the enum under the domains of its column", async (t) => {
  const ui = await openRows("select * from days")
  t.after(ui.finish)
  const { state } = ui.app
  focusPanel(state, "results")
  state.grid?.goToColumn(1)
  await ui.press("i")
  const values = state.cellEditor?.suggestions.items.filter(({ kind }) => kind === "value")
  assert.deepEqual(
    values?.map(({ label }) => label),
    ["good", "bad"],
    ui.screen(),
  )
})

test("a parameter of an enum is chosen, and one of a domain over it is typed", async (t) => {
  for (const [type, kind] of [
    ["mood", "choice"],
    ["my_mood", "text"],
  ] as const) {
    const ui = await openRows(`-- @param m ${type}\nselect * from days where mood = :m`)
    t.after(ui.finish)
    const dialog = openedDialog(ui.app.state)
    const fields = dialog?.kind === "form" ? dialog.fields : []
    assert.equal(fields.length, 1, ui.screen())
    assert.equal(fields[0]?.kind, kind)
  }
})
