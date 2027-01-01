// What `editability.ts` takes from the engine. The rest is in `editability.test.ts`.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  columnField,
  createShopDatabase,
  fakeColumn,
  fakeTable,
  inventedAdmin,
  inventedDialect,
  inventedProfile,
} from "../core/fakes/index.ts"
import type { Engine } from "../core/index.ts"
import { analyzeEditability } from "./editability.ts"

const invented: Engine = {
  id: "invented",
  name: "InventedDB",
  capabilities: {
    schemas: true,
    databases: false,
    readOnly: true,
    explain: "plan",
    enforcesSizes: true,
  },
  profile: inventedProfile,
  types: () => assert.fail("The types are not asked for."),
  dialect: inventedDialect,
  describeServer: ({ version }) => `InventedDB ${version}`,
  rowSecurity: null,
  buildChanges: () => assert.fail("No change is written."),
  buildComparison: () => assert.fail("No row is compared."),
  readPlan: () => assert.fail("No plan is asked for."),
  admin: inventedAdmin,
  structure: null,
}

test("a table of the system belongs to the engine of the connection", () => {
  const shop = createShopDatabase()
  const table = fakeTable({
    oid: 20_000,
    schema: "pg_catalog",
    name: "settings",
    columns: [fakeColumn("id", "bigint")],
    primaryKey: ["id"],
    rows: [],
  })
  shop.tables.push(table)
  const fields = table.relation.columns.map((column) => columnField(table.relation, column))
  const sql = "SELECT * FROM pg_catalog.settings"
  const { rows } = analyzeEditability(fields, sql, shop.snapshot(), invented)
  // Its dialect does not search this schema first, so the name of the table needs it, and quotes it.
  const reason = "`pg_catalog`.`settings` belongs to InventedDB itself"
  assert.deepEqual(rows, { kind: "locked", reason })
})
