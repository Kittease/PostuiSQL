// Types `:export` in the interface, on the real services: files on the disk and a copy of the seed.
import assert from "node:assert/strict"
import {
  createReadStream,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { focusPanel, openObject } from "../src/ui/actions.ts"
import { connectionsTo } from "./helpers/connection.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)
const { hostname, port } = new URL(db.url())
const project = createTestProject(
  `[profiles.seed]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\n`,
)
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })
const directory = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-export-")))
after(() => rmSync(directory, { recursive: true, force: true }))

/** The interface connected to the seed, with the rows of a statement and the focus on them. */
async function openRows(sql: string): Promise<TestInterface> {
  const ui = await project.open({ columns: 160, rows: 50 })
  await ui.press("enter")
  const { state } = ui.app
  openObject(state, { kind: "query", title: "scratch" }, sql)
  focusPanel(state, "sql")
  await ui.press("enter")
  focusPanel(state, "results")
  await ui.settle()
  return ui
}

/** Types a command and Enter, without waiting for its end. */
function type(ui: TestInterface, command: string): void {
  ui.terminal.press(":")
  ui.terminal.type(command)
  ui.terminal.press("enter")
}

const lastMessage = (ui: TestInterface) => ui.app.state.notifications.at(-1)?.message

/** The bytes in use once what nothing holds is freed. */
function usedMemory(): number {
  setFlagsFromString("--expose-gc")
  const collect: () => void = runInNewContext("gc")
  collect()
  const { heapUsed, external } = process.memoryUsage()
  return heapUsed + external
}

/** The number of lines of a file, and its first field of each line added up. */
async function readIds(file: string): Promise<{ lines: number; sum: number }> {
  let lines = 0
  let sum = 0
  let rest = ""
  for await (const chunk of createReadStream(file, "utf8")) {
    const parts = (rest + chunk).split("\n")
    rest = parts.pop() ?? ""
    for (const line of parts) {
      lines++
      sum += lines === 1 ? 0 : Number(line.slice(0, line.indexOf(",")))
    }
  }
  return { lines, sum }
}

test("a million rows are written in bounded memory, or none when cancelled", async (t) => {
  const ui = await openRows("select * from audit.events")
  t.after(ui.finish)
  const file = join(directory, "events.csv")

  type(ui, `export csv ${file}`)
  const written = /Exporting [1-9][\d,]* of ~?[\d,]+ rows/
  while (!written.test(ui.screen())) {
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
    ui.terminal.settle()
  }
  ui.terminal.press("ctrl+c")
  await ui.settle()
  assert.equal(lastMessage(ui), "The export was cancelled. No file was written.")
  assert.deepEqual(readdirSync(directory), [])

  const before = usedMemory()
  let most = 0
  let samples = 0
  type(ui, `export csv ${file}`)
  const start = performance.now()
  // Not until `most` is above 0: an export can need no more memory than there was before it.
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
  assert.equal(lastMessage(ui), `Exported 1,000,000 rows to ${file}.`)
  assert.ok(most < 40e6 && most < size / 2, `${most} bytes were in memory.`)
  const { lines, sum } = await readIds(file)
  assert.equal(lines, 1_000_001)
  assert.equal(String(sum), db.psql("select sum(id) from audit.events"))
  assert.deepEqual(readdirSync(directory), ["events.csv"])
})

test("only the selected rows are written, those never loaded included", async (t) => {
  const ui = await openRows("select id, status from orders order by id")
  t.after(ui.finish)
  const file = join(directory, "some.csv")
  await ui.press("space", "j", ..."V600j")
  type(ui, `export csv ${file}`)
  await ui.settle()
  assert.equal(lastMessage(ui), `Exported 602 rows to ${file}.`)
  const expected = db.psql("select id || ',' || status from orders order by id limit 603")
  const [header, ...rows] = readFileSync(file, "utf8").trimEnd().split("\n")
  assert.equal(header, "id,status")
  const all = expected.split("\n")
  // The first row, not the second one, then the range.
  assert.deepEqual(rows, [...all.slice(0, 1), ...all.slice(2, 603)])
})

/** Every row of a table as text, in one hash that does not depend on their order. */
const contentOf = (table: string) =>
  db.psql(`select count(*), md5(string_agg(t::text, '|' order by t::text)) from ${table} as t`)

for (const table of [
  "public.orders",
  "public.customers",
  "public.products",
  "public.type_samples",
  'public."Odd Names"',
]) {
  test(`the SQL of ${table} fills an empty copy with the same rows`, async (t) => {
    const ui = await openRows(`select * from ${table}`)
    t.after(ui.finish)
    const file = join(directory, "table.sql")
    type(ui, `export sql ${file}`)
    await ui.settle()
    assert.match(lastMessage(ui) ?? "", /^Exported [\d,]+ rows? to /)
    const before = contentOf(table)
    db.psql(
      `alter table ${table} rename to exported; create table ${table} (like exported including all)`,
    )
    assert.match(contentOf(table), /^0\|/)
    const target = targetWith()
    await withConnection(target, async (connection) => {
      await connection.query(readFileSync(file, "utf8"))
    })
    assert.equal(contentOf(table), before)
    db.psql("drop table exported cascade")
    rmSync(file)
  })
}

test("a file of every format ends with one line break", async (t) => {
  const ui = await openRows("select id, name from customers order by id limit 3")
  t.after(ui.finish)
  for (const format of ["csv", "json", "sql"]) {
    const file = join(directory, `customers.${format}`)
    type(ui, `export ${format} ${file}`)
    await ui.settle()
    assert.equal(lastMessage(ui), `Exported 3 rows to ${file}.`)
    assert.match(readFileSync(file, "utf8"), /[^\r\n]\n$/, format)
  }
})
