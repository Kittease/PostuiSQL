// Filters the rows of the seed with the filter builder, through the real services.

import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import type { ResultSet } from "../src/core/index.ts"
import { addCondition, readFilters } from "../src/engines/postgresql/sql.ts"
import { openedDialog } from "../src/ui/components/dialog.ts"
import {
  buildCondition,
  formatValues,
  takesValue,
  valueProblem,
} from "../src/ui/filter/conditions.ts"
import { filterColumns } from "../src/ui/filter/testing.ts"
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

/** The interface connected to the seed, with the rows of `public.orders`. */
async function openOrders(): Promise<TestInterface> {
  const ui = await project.open({ columns: 160, rows: 50 })
  await ui.press("enter")
  ui.app.run(async () => openTable(ui.app, { schema: "public", name: "orders" }))
  await ui.settle()
  return ui
}

/** Presses keys, then waits for the rows too: drawing the first ones can ask for them again. */
async function press(ui: TestInterface, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    await ui.press(key)
    while (ui.app.busy()) {
      await ui.settle()
    }
  }
}

const sqlOf = (ui: TestInterface) => ui.app.state.editor.vim.buffer.text

/** Adds a condition in the builder that is open. */
async function add(ui: TestInterface, column: string, wanted: string, value: string) {
  await press(ui, "a", "/")
  ui.terminal.type(column)
  await press(ui, "enter", "enter")
  const dialog = openedDialog(ui.app.state)
  assert.ok(dialog?.kind === "form", ui.screen())
  const at = dialog.fields[0]?.options.findIndex((option) => option.value === wanted) ?? -1
  assert.ok(at >= 0, wanted)
  await press(ui, ...Array<string>(at).fill("l"), "tab")
  ui.terminal.type(value)
  await press(ui, "enter")
}

test("three conditions give the expected WHERE and rows, and are shown again", async (t) => {
  const ui = await openOrders()
  t.after(ui.finish)
  await press(ui, "F")
  await add(ui, "status", "IN", "paid, shipped")
  await add(ui, "total", ">=", "100")
  await add(ui, "currency", "LIKE", "E%")
  await press(ui, "enter")
  const where = "status IN ('paid', 'shipped')\n  AND total >= 100\n  AND currency LIKE 'E%'"
  assert.equal(sqlOf(ui), `SELECT * FROM public.orders\nWHERE ${where};`)
  assert.deepEqual(ui.app.state.notifications, [])
  await press(ui, "G")
  const { grid } = ui.app.state
  const count = grid?.rowCount ?? 0
  // Written in another way than what is tested.
  const same =
    "(status = 'paid' or status = 'shipped') and not total < 100 and left(currency, 1) = 'E'"
  assert.equal(String(count), db.psql(`select count(*) from orders where ${same}`))
  assert.notEqual(count, 0)
  const last = grid?.rowAt(count - 1)?.[0]
  assert.equal(db.psql(`select count(*) from orders where id = ${last} and ${same}`), "1")

  await press(ui, "F")
  assert.deepEqual(
    ui.app.state.filterBuilder?.list.items.map(({ label }) => label),
    ["status IN ('paid', 'shipped')", "total >= 100", "currency LIKE 'E%'"],
  )
  await press(ui, "g", "g", "d", "d", "enter")
  assert.equal(
    sqlOf(ui),
    "SELECT * FROM public.orders\nWHERE total >= 100\n  AND currency LIKE 'E%';",
  )
  await press(ui, "X")
  assert.equal(sqlOf(ui), "SELECT * FROM public.orders;")
})

/** Types that the seed has no column of. */
const otherTypes = `select 'a'::"char" as c, 'a'::name as n, 'a'::char(3) as b, '1'::oid as o,
  '1'::xid as x, '1'::cid as d, '1'::money as m, '{1,1,1}'::line as l, '(1,1),(2,2)'::lseg as s, '(1,1),(2,2)'::box as r,
  '10.0.0.0/8'::cidr as i, '08:00:2b:01:02:03'::macaddr as a, B'101' as t, '10:00+01'::timetz as z,
  'a b'::tsvector as v, '(1,2)'::point as p, '<a/>'::xml as h, '{"(1,2)"}'::point[] as q`

test("the server takes every operator that is offered, on each type", async (t) => {
  const ui = await openOrders()
  t.after(ui.finish)
  const { connection } = ui.app.state.session
  assert.ok(connection)
  for (const sql of ["select * from type_samples where id = 1", otherTypes]) {
    const { fields, rows }: ResultSet = await connection.execute(sql, [])
    const columns = filterColumns(fields, connection.types)
    assert.equal(columns.length, fields.length)
    for (const [index, column] of columns.entries()) {
      const value: string = rows[0]?.[index] ?? ""
      for (const operator of column.operators) {
        const text = operator === "IN" ? formatValues([value, value]) : value
        const typed = takesValue(operator) ? text : ""
        const name = `${column.name} ${operator} ${typed}`
        assert.equal(valueProblem(column, operator, typed), null, name)
        const condition = buildCondition(column, operator, typed)
        const filtered = addCondition(sql, condition)
        const found: ResultSet = await connection.execute(filtered, []).catch((error: unknown) => {
          throw new Error(`${name}: ${error}`)
        })
        if (["=", "<=", ">=", "IN", "IS NOT NULL"].includes(operator)) {
          assert.equal(found.rows.length, 1, filtered)
        }
        // What is written is read back as the same condition.
        const back = readFilters(filtered)?.conditions.at(-1)
        assert.ok(back?.kind === "column", filtered)
        assert.deepEqual([back.operator, back.values], [operator, condition.values], filtered)
      }
    }
  }
})
