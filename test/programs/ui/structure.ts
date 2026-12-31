// The Structure tab: the parts of a table, its DDL, the way along a foreign key, a policy, and a query.
import {
  computedField,
  createFakeServices,
  fakeColumn,
  fakeTable,
} from "../../../src/core/fakes/index.ts"
import { focusPanel, openObject, showTab } from "../../../src/ui/actions.ts"
import { closeResults } from "../../../src/ui/run/run.ts"
import { openUiTest, type UiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "customer_id  fk   bigint",
  "← order_items (order_id)",
  "CREATE TABLE public.orders (",
  "Copied the DDL of orders",
  "email       unique  citext",
  "enabled, forced on the owner too",
  "own_notes  permissive  SELECT   public  USING",
  "CREATE POLICY own_notes ON public.notes",
  "(EXISTS ( SELECT 1",
  "revenue  numeric(10,2)",
  "result · 2 columns",
  "The structure could not be read. The server is starting up.",
]

async function showStructure(ui: UiTest): Promise<void> {
  ui.update((state) => {
    showTab(state, "structure")
    focusPanel(state, "results")
  })
  await ui.settle()
  console.log(ui.screen())
}

export async function run(): Promise<void> {
  const services = createFakeServices()
  services.shop.respond("select 1", {
    fields: [
      computedField("month"),
      {
        name: "revenue",
        typeOid: 1700,
        typeModifier: 655366,
        tableOid: 0,
        columnNumber: 0,
      },
    ],
    rows: [["Jan", "1.00"]],
  })
  services.shop.tables.push(
    fakeTable({
      oid: 17000,
      name: "notes",
      columns: [fakeColumn("id", "bigint")],
      rows: [],
      rowSecurity: {
        enabled: true,
        forced: true,
        policies: [
          {
            name: "own_notes",
            permissive: true,
            roles: ["public"],
            command: "SELECT",
            using: "(EXISTS ( SELECT 1\n   FROM members\n  WHERE (members.id = notes.id)))",
            check: null,
          },
        ],
      },
    }),
  )
  const ui = openUiTest({ services })
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  ui.update((state) =>
    openObject(state, { kind: "table", relation: { schema: "public", name: "orders" } }),
  )
  await showStructure(ui)
  for (const keys of [
    "3 j",
    "G",
    "ctrl+u",
    "D",
    "ctrl+d",
    "G",
    "k",
    "y",
    "D",
    "R",
    "g g",
    "/ → space c u s t",
    "enter",
    "enter",
  ]) {
    ui.press(...keys.split(" "))
    await ui.settle()
    console.log(keys, ui.screen())
  }
  console.log(services.clipboard.text)
  await showStructure(ui)
  ui.press("g", "g", "enter")
  await ui.settle()
  console.log(ui.screen())

  // As opening a table does: the rows of the one before are no longer there.
  closeResults(ui.app)
  services.catalog.failNext(new Error("The server is starting up"))
  ui.update((state) =>
    openObject(state, { kind: "table", relation: { schema: "audit", name: "events" } }),
  )
  ui.press("+")
  await showStructure(ui)
  ui.press("+")

  ui.update((state) =>
    openObject(state, { kind: "table", relation: { schema: "public", name: "notes" } }),
  )
  await showStructure(ui)
  for (const key of ["G", "enter", "escape"]) {
    ui.press(key)
    await ui.settle()
    console.log(key, ui.screen())
  }

  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, "select 1")
    focusPanel(state, "sql")
  })
  ui.press("enter")
  await ui.settle()
  await showStructure(ui)
}
