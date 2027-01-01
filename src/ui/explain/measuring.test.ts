// `:explain analyze` with an engine that cannot measure every statement.
import assert from "node:assert/strict"
import { after, describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import type { Capabilities, Engine } from "../../core/index.ts"
import { engines } from "../../engines/index.ts"
import { postgresqlEngine } from "../../engines/postgresql/postgresql.engine.ts"
import { openObject } from "../actions.ts"
import { usageOf } from "../command-line/registry.ts"
import { canMeasure, measuringProblem } from "./measuring.ts"
import { barePlan } from "./testing.ts"

const read = "select * from orders where id = :id"
const write = "delete from orders"

/** What the engines below were asked to plan. */
const asked: string[] = []

/** PostgreSQL under another name, which gives steps without a figure. */
function engineThat(explain: Capabilities["explain"]): Engine {
  return {
    ...postgresqlEngine,
    id: explain,
    name: "OtherDB",
    capabilities: { schemas: true, databases: true, readOnly: true, explain, enforcesSizes: true },
    readPlan: (_connection, sql, { analyze }) => {
      asked.push(`${analyze ? "measure" : "plan"} ${sql}`)
      return Promise.resolve(barePlan({ label: "QUERY PLAN", below: [{ label: "SCAN orders" }] }))
    },
  }
}

const planning = engineThat("plan")
const reading = engineThat("measure-reads")
// The registry is the only way for the app to find an engine. Each test file has its own process.
const registry = engines as Engine[]
registry.push(planning, reading)
after(() => {
  registry.length -= 2
})

/** The app connected to a server of an engine, with a statement in the SQL panel. */
async function open(engine: Engine, sql: string, columns = 80, rows = 24): Promise<UiTest> {
  asked.length = 0
  const services = createFakeServices()
  const { profiles } = services.config
  profiles.items = profiles.items.map((profile) => ({ ...profile, engine: engine.id }))
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  ui.press("g", "g", "enter")
  await ui.settle()
  ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, sql))
  return ui
}

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
  await ui.settle()
}

const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)

/** `:explain` as the help has it. */
function inHelp(ui: UiTest): string {
  const explain = ui.app.commands.find("explain")
  assert.ok(explain)
  return usageOf(explain)
}

test("an engine measures every statement, those that read, or none", () => {
  const cases = [postgresqlEngine, reading, planning].map((engine) => [
    canMeasure(engine),
    measuringProblem(engine, false) === null,
    measuringProblem(engine, true) === null,
  ])
  assert.deepEqual(cases, [
    [true, true, true],
    [true, true, false],
    [false, false, false],
  ])
})

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`an engine that only plans, at ${columns}x${rows}`, () => {
    test(":explain analyze says why it cannot, before it asks for anything", async () => {
      for (const sql of [read, write]) {
        const ui = await open(planning, sql, columns, rows)
        await command(ui, "explain analyze")
        assert.deepEqual(messages(ui), [
          "OtherDB does not tell how long the steps of a statement take, so :explain analyze has nothing to measure. :explain shows the steps.",
        ])
        assert.match(ui.screen().replace(/\s+/g, " "), /OtherDB does not tell .* shows the steps\./)
        assert.deepEqual([asked, ui.app.state.run.running], [[], false])
      }
    })

    test("measuring is offered nowhere", async () => {
      const ui = await open(planning, write, columns, rows)
      assert.equal(inHelp(ui), ":explain")
      ui.update((state) => {
        state.tab = "explain"
      })
      assert.match(ui.screen(), /No plan yet/)
      assert.doesNotMatch(ui.screen(), /analyze|measure/)
      ui.press(":")
      ui.terminal.type("explain")
      assert.doesNotMatch(ui.screen(), /analyze/)
      ui.press("enter")
      await ui.settle()
      assert.match(ui.screen(), /SCAN orders/)
      assert.doesNotMatch(ui.screen(), /analyze|Cost|Time|Total/)
      await command(ui, "explain verbose")
      assert.equal(messages(ui).at(-1), ':explain does not know "verbose". Type :explain alone.')
      await command(ui, "help")
      ui.press("/")
      ui.terminal.type("plan")
      assert.match(ui.screen(), /:explain +show the plan of the statement +│/)
    })
  })
}

test("an engine that measures what reads refuses a write only", async () => {
  const ui = await open(reading, write)
  assert.equal(inHelp(ui), ":explain [analyze]")
  await command(ui, "explain analyze")
  assert.deepEqual(messages(ui), [
    "OtherDB only measures statements that read, and this one writes. :explain plans it without running it.",
  ])
  await command(ui, "explain")
  assert.deepEqual(asked, [`plan ${write}`])
  const reader = await open(reading, "select 1")
  await command(reader, "explain analyze")
  assert.deepEqual(asked, ["measure select 1"])
})

test("measuring is offered with PostgreSQL, and before there is a connection", async () => {
  const ui = openUiTest()
  await ui.settle()
  assert.equal(inHelp(ui), ":explain [analyze]")
  const connected = await open(postgresqlEngine, write, 160, 50)
  assert.equal(inHelp(connected), ":explain [analyze]")
  connected.update((state) => {
    state.tab = "explain"
  })
  assert.match(connected.screen(), /:explain analyze runs it/)
})
