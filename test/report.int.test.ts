// The sample report of `test/fixtures/shop` on a copy of the seed, through the real services.
import assert from "node:assert/strict"
import { cpSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { describe, test } from "node:test"
import type { Connection } from "../src/core/index.ts"
import { connectionsTo, readValue } from "./helpers/connection.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)
const { hostname, port } = new URL(db.url())
const project = createTestProject(
  `[profiles.shop]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\n`,
)
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })
const directory = dirname(project.profiles)
const sample = join(import.meta.dirname, "fixtures", "shop", ".postuisql")
for (const folder of ["queries", "reports"]) {
  cpSync(join(sample, folder), join(directory, folder), { recursive: true })
}

const block = (title: string, sql: string) =>
  `[[blocks]]\ntitle = "${title}"\nsql = "${sql}"\ntype = "value"\ny = ["n"]\n`
const writeReport = (name: string, ...blocks: string[]) =>
  writeFileSync(join(directory, "reports", `${name}.toml`), blocks.join("\n"))

async function open(name: string, size = { columns: 120, rows: 40 }): Promise<TestInterface> {
  const ui = await project.open(size)
  await ui.press("enter")
  ui.terminal.press(":")
  ui.terminal.type(`report ${name}`)
  await ui.press("enter")
  return ui
}

const blocksOf = (ui: TestInterface) => ui.app.state.report.opened?.blocks ?? []
const errorsOf = (ui: TestInterface) => blocksOf(ui).map(({ error }) => error)
const tilesOf = (ui: TestInterface) => blocksOf(ui).map(({ chart }) => chart?.tile?.text ?? null)

const sleeping = `select count(*) from pg_stat_activity where datname = '${db.name}' and state = 'active' and query like '%pg_sleep(%' and pid <> pg_backend_pid()`

/** Waits until the server runs a query that sleeps. */
async function untilSleeping(watcher: Connection): Promise<void> {
  for (let tries = 0; tries < 500; tries++) {
    if ((await readValue(watcher, sleeping)) === "1") {
      return
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
  }
  assert.fail("The query did not start.")
}

describe("the sample report", () => {
  for (const [columns, rows] of [
    [120, 40],
    [80, 24],
    [160, 50],
  ] as const) {
    test(`draws its tile, its table and its charts at ${columns}x${rows}`, async (t) => {
      const ui = await open("sales-dashboard", { columns, rows })
      t.after(ui.finish)
      assert.match(ui.screen(), /Parameters of Sales dashboard/)
      assert.match(ui.screen(), /since \(date\) +2026-07-01/)
      await ui.press("enter")
      assert.deepEqual(errorsOf(ui), [null, null, null, null])
      const december =
        "select round(sum(total)) from orders where status in ('paid', 'shipped') and created_at >= '2026-12-01'"
      assert.equal(tilesOf(ui)[0]?.replaceAll(",", ""), db.psql(december))
      const screen = ui.screen()
      for (const text of [
        /6 Report · Sales dashboard/,
        /december/,
        /USB-C cable/,
        /█/,
        /■ paid {2}■ refunded/,
        /[⠁-⣿]{3}/,
        /4 blocks · refreshed \d\d:\d\d:\d\d · every 5 min/,
      ]) {
        assert.match(screen, text)
      }
    })
  }

  test("a parameter changes every query that has it", async (t) => {
    const ui = await open("sales-dashboard")
    t.after(ui.finish)
    ui.terminal.press("ctrl+u")
    ui.terminal.type("2026-11-01")
    await ui.press("enter")
    assert.match(ui.screen(), /2026-11/)
    assert.doesNotMatch(ui.screen(), /2026-07/)
  })

  test("a value that the server refuses fails its blocks, and not the others", async (t) => {
    const ui = await open("sales-dashboard")
    t.after(ui.finish)
    ui.terminal.press("ctrl+u")
    ui.terminal.type("soon")
    await ui.press("enter")
    const [tile, ...others] = errorsOf(ui)
    assert.equal(tile, null)
    for (const error of others) {
      assert.match(error ?? "", /soon/)
    }
    assert.match(ui.screen(), /3 of 4 blocks failed/)
  })
})

test("a block that fails or writes does not prevent the others, and changes nothing", async (t) => {
  const count = "select count(*) from public.newsletter_signups"
  const before = db.psql(count)
  writeReport(
    "mixed",
    block("Wrong", "select nope as n"),
    block("Write", "insert into public.newsletter_signups default values returning 1 as n"),
    block("Right", "select 42 as n"),
  )
  const ui = await open("mixed")
  t.after(ui.finish)
  assert.match(errorsOf(ui)[0] ?? "", /column "nope" does not exist/)
  assert.match(errorsOf(ui)[1] ?? "", /^A report can only read: cannot execute INSERT/)
  assert.deepEqual(tilesOf(ui), [null, null, "42"])
  assert.equal(db.psql(count), before)
})

test("r reads the rows again", async (t) => {
  db.psql("create table refresh_log (id int); insert into refresh_log values (1)")
  writeReport("log", block("Rows", "select count(*) as n from refresh_log"))
  const ui = await open("log")
  t.after(ui.finish)
  assert.deepEqual(tilesOf(ui), ["1"])
  db.psql("insert into refresh_log values (2)")
  await ui.press("r")
  assert.deepEqual(tilesOf(ui), ["2"])
})

test("Ctrl+c stops the query on the server, and the connection still works", async (t) => {
  writeReport(
    "slow",
    block("First", "select 1 as n"),
    block("Slow", "select 2 as n from pg_sleep(600)"),
    block("Last", "select 3 as n"),
  )
  await withConnection(targetWith(), async (watcher) => {
    const ui = await project.open({ columns: 120, rows: 40 })
    t.after(ui.finish)
    await ui.press("enter")
    ui.terminal.press(":")
    ui.terminal.type("report slow")
    ui.terminal.press("enter")
    await untilSleeping(watcher)
    ui.terminal.settle()
    // One after another: the last one has not started.
    assert.deepEqual(
      blocksOf(ui).map(({ activity }) => activity),
      ["idle", "running", "waiting"],
    )
    await ui.press("ctrl+c")
    assert.equal(await readValue(watcher, sleeping), "0")
    assert.deepEqual(tilesOf(ui), ["1", null, null])
    assert.match(ui.screen(), /Cancelled\./)
    const { connection } = ui.app.state.session
    assert.equal(connection?.transactionState, "idle")
    assert.ok(connection)
    assert.equal(await readValue(connection, "select 5"), "5")
  })
})

test("a report made with the keys runs its blocks on the server, and again once reopened", async (t) => {
  const ui = await project.open({ columns: 120, rows: 40 })
  t.after(ui.finish)
  await ui.press("enter")
  for (const key of ["g", "4", "R"]) {
    await ui.press(key)
  }
  ui.terminal.type("made")
  await ui.press("enter")
  // The snippet with its chart, then the default of its parameter.
  for (const key of ["a", "j", "enter", "enter"]) {
    await ui.press(key)
  }
  assert.match(ui.screen(), /since \(date\) +2026-01-01/)
  await ui.press("enter")
  assert.deepEqual(errorsOf(ui), [null])
  await ui.press("a")
  await ui.press("enter")
  ui.terminal.type("select count(*) as n")
  ui.terminal.press("enter")
  ui.terminal.type("from orders where status = :status")
  for (const key of ["tab", "tab", "h", "tab", "tab"]) {
    ui.terminal.press(key)
  }
  ui.terminal.type("n")
  await ui.press("enter")
  ui.terminal.type("pending")
  await ui.press("enter")
  assert.deepEqual(errorsOf(ui), [null, null])
  const pending = db.psql("select count(*) from orders where status = 'pending'")
  assert.equal(tilesOf(ui).at(1)?.replaceAll(",", ""), pending)
  await ui.press("K")
  await ui.press(">")

  const again = await open("made")
  t.after(again.finish)
  await again.press("enter")
  assert.deepEqual(errorsOf(again), [null, null])
  assert.equal(tilesOf(again).at(1), tilesOf(ui).at(1))
  assert.deepEqual(
    blocksOf(again).map(({ block }) => block),
    blocksOf(ui).map(({ block }) => block),
  )
})
