// A table without a primary key, in an engine that numbers its rows: how it is opened and edited.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import {
  columnField,
  createFakeServices,
  type FakeServices,
  fakeColumn,
  fakeTable,
} from "../../core/fakes/index.ts"
import type { Field, Row } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { lastSessionPath } from "../last-session.ts"

const logs = { schema: "public", name: "logs" }
const sql = 'SELECT "row number", * FROM public.logs'
const rows: readonly Row[] = [
  ["1", "started", "10"],
  ["2", "stopped", null],
]

/** Services whose database has such a table, and answers the statement that opens it. */
function servicesWithLogs(): FakeServices {
  const services = createFakeServices()
  const table = fakeTable({
    oid: 20_000,
    name: "logs",
    columns: [
      fakeColumn("line", "text", { nullable: true }),
      fakeColumn("size", "integer", { nullable: true }),
    ],
    rows: rows.map((row) => row.slice(1)),
  })
  const relation = { ...table.relation, rowNumber: { name: "row number", number: -1 } }
  services.shop.tables.push({ ...table, relation })
  const number: Field = {
    name: "row number",
    typeOid: 20,
    typeModifier: -1,
    tableOid: relation.oid,
    columnNumber: -1,
  }
  const fields = [number, ...relation.columns.map((column) => columnField(relation, column))]
  services.shop.respond(sql, { fields, rows })
  return services
}

async function openLogs(columns: number, height: number): Promise<UiTest> {
  const ui = openUiTest({ columns, rows: height, services: servicesWithLogs() })
  await ui.settle()
  ui.press("0", "enter")
  await ui.settle()
  ui.update((state) => {
    openObject(state, { kind: "table", relation: logs })
    focusPanel(state, "sql")
  })
  ui.press("enter")
  await ui.settle()
  ui.update((state) => {
    focusPanel(state, "results")
    state.notifications = []
  })
  return ui
}

const sqlOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text

for (const [columns, height] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${height}`, () => {
    test("its statement has the number, and an edit compares the whole row", async () => {
      const ui = await openLogs(columns, height)
      assert.equal(sqlOf(ui), `${sql};`)
      assert.match(ui.screen(), /row number/)
      ui.update(({ grid }) => grid?.goToColumn(1))
      ui.press("i", "end", "ctrl+u")
      ui.terminal.type("restarted")
      ui.press("enter")
      assert.match(ui.screen(), /restarted/)
      const original = [
        { column: "line", value: "started" },
        { column: "size", value: "10" },
      ]
      const key = [{ column: "row number", value: "1" }]
      const [edited] = ui.app.state.queue.changes
      assert.deepEqual(edited, {
        kind: "update",
        id: edited?.id,
        relation: logs,
        key,
        edits: [{ column: "line", from: "started", to: { kind: "value", value: "restarted" } }],
        original,
      })

      ui.press("d", "d")
      await ui.settle()
      const [deleted, ...others] = ui.app.state.queue.changes
      assert.deepEqual(others, [])
      assert.ok(deleted?.kind === "delete", ui.screen())
      assert.deepEqual([deleted.key, deleted.original], [key, original])
    })

    test("the number itself cannot be edited", async () => {
      const ui = await openLogs(columns, height)
      ui.update(({ grid }) => grid?.goToColumn(0))
      ui.press("i")
      assert.deepEqual(ui.app.state.queue.changes, [])
      assert.match(
        ui.app.state.notifications.map(({ message }) => message).join(),
        /system column of logs/,
      )
    })
  })
}

test("it is opened in the same way when the app starts on it", async () => {
  const services = servicesWithLogs()
  services.files.contents.set(
    lastSessionPath(services),
    JSON.stringify({
      profile: { scope: "repo", name: "shop-staging" },
      repository: "/work/shop/.postuisql",
      table: logs,
    }),
  )
  const ui = openUiTest({ services })
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  assert.equal(sqlOf(ui), `${sql};`)
  assert.match(ui.screen(), /stopped/)
})
