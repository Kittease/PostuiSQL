// The Structure tab on a copy of the seed, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { describe, test } from "node:test"
import type { RelationRef } from "../src/core/index.ts"
import { focusPanel, openObject, showTab } from "../src/ui/actions.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const project = createTestProject(
  `[profiles.shop]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\n`,
)
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

/** The size of a screen where nothing is cut. */
const large = { columns: 200, rows: 60 }

const orders: RelationRef = { schema: "public", name: "orders" }

/** Connects to the seed and shows the structure of a table. */
async function openStructure(relation: RelationRef, size = large): Promise<TestInterface> {
  const ui = await project.open(size)
  await ui.press("enter")
  assert.notEqual(ui.app.state.session.connection, null)
  openObject(ui.app.state, { kind: "table", relation })
  await showStructure(ui)
  return ui
}

async function showStructure(ui: TestInterface): Promise<void> {
  showTab(ui.app.state, "structure")
  focusPanel(ui.app.state, "results")
  ui.app.redraw()
  await ui.settle()
}

/** The lines of the panel, with two spaces between the cells. */
function lines(ui: TestInterface): string[] {
  const at = ui.terminal.find("6  Results")
  assert.ok(at)
  const shown: string[] = []
  for (const line of ui.terminal.screen().slice(at.y + 1)) {
    if (line.charAt(at.x - 3) !== "│") {
      break
    }
    shown.push(line.slice(at.x - 1, -1).trimEnd())
  }
  return shown
}

function cells(ui: TestInterface): string[] {
  return lines(ui)
    .filter((line) => line !== "")
    .map((line) => line.trim().replace(/ {2,}/g, "  "))
}

const ordersParts = [
  "Column  Key  Type  Null  Default",
  "id  pk  bigint  no  by default as identity",
  "customer_id  fk  bigint  no",
  "status  order_status  no  'pending'::order_status",
  "total  numeric(10,2)  no",
  "currency  char(3)  no  'EUR'::bpchar",
  "details  jsonb  no  '{}'::jsonb",
  "shipped_at  timestamptz  yes",
  "created_at  timestamptz  no  now()",
  "updated_at  timestamptz  no  now()",
  "Index  Kind  Definition",
  "orders_pkey  primary  btree (id)",
  "orders_created_at_idx  btree (created_at DESC)",
  "orders_customer_id_idx  btree (customer_id)",
  "orders_pending_idx  btree (created_at) WHERE (status = 'pending'::order_status)",
  "Constraint  Definition",
  "orders_pkey  PRIMARY KEY (id)",
  "Foreign key  References  Name",
  "customer_id  → customers (id)  orders_customer_id_fkey",
  "Referenced by  Column  Rule  Name",
  "← order_items (order_id)  id  delete: cascade  order_items_order_id_fkey",
  "← order_lines (order_id)  id  delete: cascade  order_lines_order_id_fkey",
  "Trigger  State  Definition",
  "orders_record_change  enabled  AFTER INSERT OR DELETE OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION audit.record_order_change()",
  "orders_set_updated_at  enabled  BEFORE UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION set_updated_at()",
]

test("orders has every column, key, index, foreign key and trigger of the seed", async (t) => {
  const ui = await openStructure(orders)
  t.after(ui.finish)
  assert.deepEqual(cells(ui), ordersParts)
})

test("the DDL is the text of the catalog", async (t) => {
  for (const relation of [orders, { schema: "public", name: "Odd Names" }]) {
    const ui = await openStructure(relation)
    t.after(ui.finish)
    const { connection } = ui.app.state.session
    assert.ok(connection)
    const ddl = await ui.app.services.catalog.ddl(connection, relation)
    await ui.press("D")
    assert.equal(lines(ui).join("\n").trimEnd(), ddl.trimEnd())
  }
})

test("Enter on a policy shows a statement that the server takes back", async (t) => {
  db.psql(`
    CREATE TABLE notes (id integer PRIMARY KEY, team integer);
    CREATE POLICY "Own team" ON notes AS RESTRICTIVE FOR UPDATE TO public
      USING (EXISTS (SELECT FROM orders WHERE orders.id = team)) WITH CHECK (team > 0);
    ALTER TABLE notes ENABLE ROW LEVEL SECURITY;`)
  const ui = await openStructure({ schema: "public", name: "notes" })
  t.after(ui.finish)
  const shown = cells(ui)
  assert.deepEqual(shown.slice(-4, -1), [
    "Row security",
    "enabled, except for the owner",
    "Policy  Kind  Command  Roles  Definition",
  ])
  assert.match(
    shown.at(-1) ?? "",
    /^Own team {2}restrictive {2}UPDATE {2}public {2}USING \(\(EXISTS/,
  )
  await ui.press("G", "enter")
  const statement = ui.app.state.detail?.value ?? ""
  const policies = "SELECT * FROM pg_policies WHERE tablename = 'notes'"
  const before = db.psql(policies)
  db.psql(`DROP POLICY "Own team" ON notes; ${statement}`)
  assert.equal(db.psql(policies), before)
})

test("a composite foreign key leads to its table, and back", async (t) => {
  const ui = await openStructure({ schema: "public", name: "order_line_returns" })
  t.after(ui.finish)
  const row = "order_id, line_number  → order_lines (order_id, line_number)"
  assert.ok(cells(ui).some((line) => line.startsWith(row)))
  ui.terminal.press("/")
  ui.terminal.type("→ order_lines")
  await ui.press("enter", "enter")
  assert.deepEqual(ui.app.state.open, {
    kind: "table",
    relation: { schema: "public", name: "order_lines" },
  })
  await showStructure(ui)
  const shown = cells(ui)
  assert.ok(shown.includes("order_id  pk fk  bigint  no"))
  assert.ok(shown.includes("order_lines_quantity_check  CHECK (quantity > 0)"))
  assert.ok(shown.some((line) => line.startsWith("← order_line_returns (order_id, line_number)")))
})

describe("a query", () => {
  test("has the columns of its result, with the types of the server", async (t) => {
    const ui = await project.open(large)
    t.after(ui.finish)
    await ui.press("enter")
    const sql =
      "select count(*), sum(total)::numeric(12,3) as total, max(created_at) as last, 'x'::varchar(5) as code, array_agg(status) as all from orders"
    openObject(ui.app.state, { kind: "query", title: "scratch" }, sql)
    focusPanel(ui.app.state, "sql")
    await ui.press("enter")
    await showStructure(ui)
    assert.deepEqual(cells(ui), [
      "Column  Type",
      "count  bigint",
      "total  numeric(12,3)",
      "last  timestamptz",
      "code  varchar(5)",
      "all  order_status[]",
    ])
  })

  test("on the open table keeps the structure of the table", async (t) => {
    const ui = await openStructure(orders)
    t.after(ui.finish)
    ui.app.state.editor.vim.replaceText(
      "select id, total * 2 as twice from orders where total > 5 order by id limit 3",
    )
    focusPanel(ui.app.state, "sql")
    await ui.press("enter")
    assert.equal(ui.app.state.run.failure, null)
    assert.equal(ui.app.state.run.results[0]?.fields.length, 2)
    await showStructure(ui)
    assert.deepEqual(cells(ui), ordersParts)
  })
})

test("R shows an index that was just created", async (t) => {
  const ui = await openStructure({ schema: "public", name: "products" })
  t.after(ui.finish)
  db.psql("CREATE INDEX products_stock_idx ON public.products (stock)")
  await ui.press("j")
  assert.ok(!cells(ui).join("\n").includes("products_stock_idx"))
  await ui.press("R")
  assert.ok(cells(ui).includes("products_stock_idx  btree (stock)"))
})
