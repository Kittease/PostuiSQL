// The history of what runs on a copy of the seed, through the real services: a profile that writes
// and one that is read-only, before and after a restart.
import assert from "node:assert/strict"
import { globSync, mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { focusPanel, openObject } from "../src/ui/actions.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const profile = (name: string, readOnly: boolean) =>
  `[profiles.${name}]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\nread_only = ${readOnly}\n`
const project = createTestProject(profile("a-writer", false) + profile("b-reader", true))
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

const { directory } = project
const home = mkdtempSync(join(directory, "home-"))

/** Opens the interface, always for the same user, and connects to one of the profiles. */
async function connect(readOnly: boolean): Promise<TestInterface> {
  const ui = await project.open({ home })
  // The cursor starts on the profile that was used last.
  await ui.press("g", "g", ...(readOnly ? ["j", "enter"] : ["enter"]))
  assert.equal(ui.app.state.profile?.readOnly, readOnly)
  return ui
}

async function command(ui: TestInterface, line: string): Promise<void> {
  ui.terminal.press(":")
  ui.terminal.type(line)
  await ui.press("enter")
}

async function runAll(ui: TestInterface, sql: string): Promise<void> {
  openObject(ui.app.state, { kind: "query", title: "test" }, sql)
  focusPanel(ui.app.state, "sql")
  await command(ui, "run")
}

/** What the history shows: how each statement ended, and its text. */
function shown(ui: TestInterface): readonly string[] {
  const rows = ui.app.state.history.picker?.rows ?? []
  return rows.map(({ entry }) => `${entry.outcome} · ${entry.detail} · ${entry.sql}`)
}

test("what ran on each profile is found again after a restart", async () => {
  const write = "insert into public.newsletter_signups default values"
  const writer = await connect(false)
  await runAll(writer, `${write};\nselect id from public.orders limit 3;\nselect nope`)
  await writer.finish()
  const reader = await connect(true)
  await runAll(reader, `select 1;\n${write}`)
  await reader.finish()

  const again = await connect(false)
  await command(again, "history")
  assert.deepEqual(shown(again), [
    'failed · column "nope" does not exist · select nope',
    "done · SELECT · select id from public.orders limit 3",
    `done · INSERT 0 1 · ${write}`,
  ])
  again.terminal.type("orders")
  await again.press("enter")
  await again.press("enter")
  assert.equal(again.app.state.run.results.at(0)?.sql, "select id from public.orders limit 3")
  await again.finish()

  const readOnly = await connect(true)
  await command(readOnly, "history")
  assert.deepEqual(shown(readOnly), [
    `failed · cannot execute INSERT in a read-only transaction · ${write}`,
    "done · SELECT · select 1",
  ])
  await readOnly.finish()

  assert.deepEqual(globSync(".postuisql/**/*", { cwd: directory }), [
    join(".postuisql", "profiles.toml"),
  ])
  assert.equal(globSync(".postuisql/state/history/*.jsonl", { cwd: home }).length, 2)
})
