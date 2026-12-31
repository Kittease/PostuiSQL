// Compares what is exported of `type_samples`, a table with every type, with what v0.1.0 wrote.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { focusPanel, openObject } from "../src/ui/actions.ts"
import { cliProfile, createCliProject } from "./helpers/cli.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject } from "./helpers/interface.ts"

const db = createTestDatabase()
const profile = cliProfile("seed", { url: db.url(), user: "postuisql", readOnly: true })
const sql = "select * from type_samples order by id"
/** Without the columns whose longest value would make every line of a table as long. */
const narrowSql =
  "select id, label, a_real, a_numeric, a_boolean, a_date, an_enum, some_integers from type_samples order by id"

/** What v0.1.0 wrote, byte for byte. */
function expected(name: string): string {
  return readFileSync(fileURLToPath(new URL(`./fixtures/exports/${name}`, import.meta.url)), "utf8")
}

test("the command line prints the same table, JSON and CSV", () => {
  const cli = createCliProject(profile)
  for (const [format, name, statement] of [
    ["table", "type-samples-table.txt", narrowSql],
    ["json", "type-samples-json.txt", sql],
    ["csv", "type-samples.csv", sql],
  ] as const) {
    const args = ["query", "seed", statement, "--format", format]
    const { status, stdout, stderr } = cli.run(args, { PGPASSWORD: "postuisql" })
    assert.equal(status, 0, stderr)
    assert.equal(stdout, expected(name), format)
  }
})

test("the interface exports the same CSV, JSON and SQL", async (t) => {
  const project = createTestProject(profile)
  const { hostname, port } = new URL(db.url())
  // The password of each role of the development server is its name.
  writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })
  const ui = await project.open({ columns: 160, rows: 50 })
  t.after(ui.finish)
  await ui.press("enter")
  const { state } = ui.app
  openObject(state, { kind: "query", title: "scratch" }, sql)
  focusPanel(state, "sql")
  await ui.press("enter")
  focusPanel(state, "results")
  await ui.settle()
  for (const [format, name] of [
    ["csv", "type-samples.csv"],
    ["json", "type-samples-json.txt"],
    ["sql", "type-samples.sql"],
  ] as const) {
    const file = join(project.directory, name)
    ui.terminal.press(":")
    ui.terminal.type(`export ${format} ${file}`)
    ui.terminal.press("enter")
    await ui.settle()
    assert.match(state.notifications.at(-1)?.message ?? "", /^Exported \d+ rows to /)
    assert.equal(readFileSync(file, "utf8"), expected(name), format)
  }
})
