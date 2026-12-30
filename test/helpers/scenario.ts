// Someone at the keyboard of PostuiSQL, for the scenarios of test/e2e/: keys, and what the screen
// shows, on the real services and a copy of the seed.
import assert from "node:assert/strict"
import { cpSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { shownPopup } from "../../src/ui/editor/completion.ts"
import { createTestDatabase, type TestDatabase } from "./db.ts"
import { createTestProject, type TestInterface, type TestProject } from "./interface.ts"
import { timeLimit } from "./speed.ts"

/** The sizes of the screen that every scenario runs at. */
export const screenSizes = [
  { columns: 80, rows: 24 },
  { columns: 160, rows: 50 },
] as const

/** The limit of one scenario at one size: with two of them, all end within a minute. */
export const scenarioLimit = timeLimit(15_000)

const samples = fileURLToPath(new URL("../../seed/.postuisql/queries", import.meta.url))

/** The seed with its snippets, and a profile named `shop` that connects to it as a role that can write. */
export interface Shop {
  readonly db: TestDatabase
  readonly project: TestProject
}

/** Copies the seed for one scenario, until the end of the suite that calls it. */
export function createShop({ readOnly }: { readonly readOnly: boolean }): Shop {
  const db = createTestDatabase()
  const { hostname, port } = new URL(db.url())
  const project = createTestProject(
    `[profiles.shop]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\nread_only = ${readOnly}\n`,
  )
  // The password of each role of the development server is its name.
  writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })
  cpSync(samples, join(dirname(project.profiles), "queries"), { recursive: true })
  return { db, project }
}

/** What the database holds: a line for each table, with a hash of its rows, then the sequences. */
export function contentOf(db: TestDatabase): string[] {
  const text = db.psql(`
    SELECT format(
      'SELECT %L, count(*), sum(hashtextextended(t::text, 0)) FROM %I.%I AS t',
      schemaname || '.' || tablename, schemaname, tablename
    )
    FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
    ORDER BY 1 \\gexec
    SELECT schemaname || '.' || sequencename, last_value FROM pg_sequences ORDER BY 1`)
  return text.split("\n")
}

/** Types a line after `:`, and runs it. */
export async function runCommand(ui: TestInterface, line: string): Promise<void> {
  ui.terminal.press(":")
  ui.terminal.type(line)
  await ui.press("enter")
}

/** Searches the Schema panel for a table, and opens it. */
export async function openFromSchema(ui: TestInterface, table: string): Promise<void> {
  await ui.press("g", "2", "/")
  ui.terminal.type(table)
  await ui.press("enter", "enter")
}

/** Keeps the rows whose `id` is over a number, with the filter builder. */
export async function keepAfter(ui: TestInterface, id: string): Promise<void> {
  await ui.press("F", "a", "/")
  ui.terminal.type("id")
  await ui.press("enter", "enter")
  assert.match(ui.screen(), /─ Filter by id ─/)
  // The operators are =, <>, <, <=, then >.
  await ui.press("l", "l", "l", "l", "tab")
  ui.terminal.type(id)
  await ui.press("enter")
  assert.match(ui.screen(), new RegExp(` and +id > ${id} `))
  await ui.press("enter")
}

/** Types a text in the SQL panel, in place of what it holds. */
export async function writeSql(ui: TestInterface, sql: string): Promise<void> {
  await ui.press("g", "5", "g", "g", "d", "G", "i")
  for (const [index, line] of sql.split("\n").entries()) {
    if (index > 0) {
      ui.terminal.press("enter")
    }
    ui.terminal.type(line)
    if (shownPopup(ui.app.state) !== null) {
      // Enter would accept a suggestion, and Escape only closes them.
      ui.terminal.press("escape")
    }
  }
  await ui.press("escape")
  assert.equal(ui.app.state.editor.vim.buffer.text, sql)
}

/** The text of the SQL and Results panels on the screen, on one line, as words wrap. */
export function mainText(ui: TestInterface): string {
  const lines = ui.terminal.screen()
  const left = lines[0]?.indexOf("╭─ 5 SQL") ?? -1
  assert.ok(left > 0, ui.screen())
  return lines
    .slice(0, -2)
    .map((line) => line.slice(left).replace(/^│|│$/g, "").trim())
    .join(" ")
    .replace(/ +/g, " ")
}

/** The line of the screen with the mode, the profile and the last message. */
export function statusLine(ui: TestInterface): string {
  return ui.terminal.screen().at(-2) ?? ""
}
