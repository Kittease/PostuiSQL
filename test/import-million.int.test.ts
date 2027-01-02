// Types `:import` in the interface with files of a million rows. The shorter ones are in
// `import.int.test.ts`.
import assert from "node:assert/strict"
import {
  closeSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { openTable } from "../src/ui/open-table.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const project = createTestProject(
  `[profiles.seed]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\n`,
)
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })
const directory = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-import-")))
after(() => rmSync(directory, { recursive: true, force: true }))

const count = 1_000_000

/** Writes a file of a million rows, of which one can have another reference. */
function writeRows(name: string, badRow = 0): string {
  const path = join(directory, name)
  const file = openSync(path, "w")
  let text = "id,customer_id,at,label,ignored\n"
  for (let row = 1; row <= count; row++) {
    const customer = row === badRow ? 999_999_999 : (row % 50) + 1
    text += `${row},${customer},2026-12-30 12:00:00+00,"event, number ${row}",x\n`
    if (row % 10_000 === 0) {
      writeSync(file, text)
      text = ""
    }
  }
  closeSync(file)
  return path
}

/** The interface connected to the seed, with a new and empty table open. */
async function openNewTable(name: string): Promise<TestInterface> {
  db.psql(
    `CREATE TABLE ${name} (id int PRIMARY KEY, customer_id int REFERENCES customers, at timestamptz, label text)`,
  )
  const ui = await project.open({ columns: 160, rows: 50 })
  await ui.press("enter")
  openTable(ui.app, { schema: "public", name })
  await ui.settle()
  return ui
}

/** Types the command, and accepts to skip a column and then the preview. */
async function startImport(ui: TestInterface, file: string): Promise<void> {
  ui.terminal.press(":")
  ui.terminal.type(`import ${file}`)
  await ui.press("enter")
  assert.match(ui.screen(), /1 column that is not in/)
  await ui.press("y")
  assert.match(ui.screen(), /1,000,000 rows of .*\.csv will be added/)
  ui.terminal.press("enter")
}

/** The bytes in use once what nothing holds is freed. */
function usedMemory(): number {
  setFlagsFromString("--expose-gc")
  const collect: () => void = runInNewContext("gc")
  collect()
  const { heapUsed, external } = process.memoryUsage()
  return heapUsed + external
}

const lastMessage = (ui: TestInterface) => ui.app.state.notifications.at(-1)?.message

test("a file of a million rows is imported in bounded memory, or not at all when cancelled", async (t) => {
  const file = writeRows("million.csv")
  const ui = await openNewTable("imported")
  t.after(ui.finish)
  const before = usedMemory()

  await startImport(ui, file)
  while (!/Importing [1-9][\d,]* of 1,000,000 rows/.test(ui.screen())) {
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
    ui.terminal.settle()
  }
  ui.terminal.press("ctrl+c")
  await ui.settle()
  assert.equal(lastMessage(ui), "The import was cancelled. Nothing was written.")
  assert.equal(db.psql("SELECT count(*) FROM imported"), "0")

  await startImport(ui, file)
  const start = performance.now()
  let most = 0
  let samples = 0
  while (ui.app.state.busy.length > 0 || samples === 0) {
    samples++
    most = Math.max(most, usedMemory() - before)
    await new Promise<void>((resolve) => setTimeout(resolve, 250))
  }
  await ui.settle()
  const { size } = statSync(file)
  t.diagnostic(
    `${(size / 1e6).toFixed(0)} MB in ${((performance.now() - start) / 1000).toFixed(1)} s, with ${(most / 1e6).toFixed(0)} MB more in memory at most`,
  )
  assert.equal(lastMessage(ui), "1,000,000 rows imported into public.imported.")
  assert.ok(most < 40e6 && most < size / 2, `${most} bytes were in memory.`)
  assert.equal(
    db.psql("SELECT count(*), sum(id), min(label), count(DISTINCT customer_id) FROM imported"),
    "1000000|500000500000|event, number 1|50",
  )
})

test("the row at fault of a long file is named, and nothing is written", async (t) => {
  const file = writeRows("refused.csv", 765_432)
  const ui = await openNewTable("refused")
  t.after(ui.finish)
  await startImport(ui, file)
  await ui.settle()
  assert.match(ui.screen(), /Import failed/)
  assert.match(ui.screen(), /Row 765,432, column customer_id: /)
  assert.equal(db.psql("SELECT count(*) FROM refused"), "0")
})
