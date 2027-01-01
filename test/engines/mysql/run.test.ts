// What is asked before a statement that ends the transaction of the user, as `CREATE TABLE` does on
// MySQL and MariaDB.
import assert from "node:assert/strict"
import { after, describe, test } from "node:test"
import type { Engine } from "../../../src/core/index.ts"
import { engines } from "../../../src/generated/engines.ts"
import { focusPanel, openObject } from "../../../src/ui/actions.ts"
import { openUiTest, type UiTest } from "../../helpers/ui.ts"
import { engineFor } from "./subject.ts"

// Only for this process: no user reaches these engines before they are registered.
const registry = engines as Engine[]
const added = [engineFor(false), engineFor(true)]
registry.push(...added)
after(() => {
  registry.splice(registry.length - added.length, added.length)
})

const create = "create table a (id int)"

/** The SQL panel with a text, connected to a database that passes for one of the engine. */
async function open(engine: string, sql: string, columns: number, rows: number): Promise<UiTest> {
  const ui = openUiTest({ columns, rows })
  ui.services.shop.respond(create, { command: "CREATE TABLE" })
  await ui.settle()
  ui.press("g", "g", "enter")
  await ui.settle()
  const { connection } = ui.app.state.session
  assert.ok(connection !== null)
  Object.assign(connection, { target: { ...connection.target, engine } })
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  })
  return ui
}

async function run(ui: UiTest): Promise<string> {
  ui.press(":")
  ui.terminal.type("run")
  ui.press("enter")
  await ui.settle()
  return ui.screen().replace(/[│\s]+/g, " ")
}

const question =
  /It commits the transaction that is open: ROLLBACK will no longer undo what was done/

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    for (const engine of ["mysql", "mariadb"]) {
      test(`${engine} asks before DDL in a transaction that is open`, async () => {
        const ui = await open(engine, `begin; ${create}`, columns, rows)
        assert.match(await run(ui), question)
        const { current } = ui.services.connections
        ui.press("n")
        await ui.settle()
        assert.deepEqual(current?.statements.includes(create), false)
        assert.equal(current?.transactionState, "idle")
      })

      test(`${engine} does not ask without one`, async () => {
        const ui = await open(engine, create, columns, rows)
        assert.doesNotMatch(await run(ui), question)
        assert.ok(ui.services.connections.current?.statements.includes(create))
      })
    }

    test("PostgreSQL can undo it, and does not ask", async () => {
      const ui = await open("postgresql", `begin; ${create}`, columns, rows)
      assert.doesNotMatch(await run(ui), question)
      assert.ok(ui.services.connections.current?.statements.includes(create))
    })
  })
}
