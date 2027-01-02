import assert from "node:assert/strict"
import { test } from "node:test"
import { createShopDatabase } from "../core/fakes/index.ts"
import type { CatalogSnapshot, Connection } from "../core/index.ts"
import { createCatalogService, foreignKeysOf, withoutSystemSchemas } from "./catalog.ts"

const shop = createShopDatabase().snapshot()

test("withoutSystemSchemas leaves out PostgreSQL's own schemas and what they hold", () => {
  const [events, ...others] = shop.relations
  assert.ok(events)
  const snapshot: CatalogSnapshot = {
    ...shop,
    relations: [events, ...others, { ...events, schema: "pg_catalog", name: "pg_class" }],
    enums: [...shop.enums, { oid: 1, schema: "information_schema", name: "yes_or_no", labels: [] }],
    searchPath: ["pg_catalog", "public"],
  }
  assert.deepEqual(withoutSystemSchemas(snapshot), {
    ...shop,
    schemas: [
      { name: "audit", system: false },
      { name: "public", system: false },
    ],
  })
})

test("a read that ends after a later one does not take its place", async () => {
  const answers: ((snapshot: CatalogSnapshot) => void)[] = []
  const none = () => Promise.reject(new Error("Not asked"))
  const catalog = createCatalogService({
    databases: none,
    snapshot: () => new Promise((resolve) => answers.push(resolve)),
    detail: none,
    ddl: none,
  })
  // The service only asks it whether it is closed.
  const connection = { closed: false } as Connection
  const before: CatalogSnapshot = { ...shop, relations: [] }
  const first = catalog.refresh(connection)
  const second = catalog.refresh(connection)
  answers[1]?.(shop)
  assert.equal(await second, shop)
  answers[0]?.(before)
  assert.equal(await first, before)
  assert.equal(await catalog.snapshot(connection), shop)
  assert.equal(answers.length, 2)
})

test("foreignKeysOf finds the foreign keys in both directions", () => {
  const names = (relation: string) => {
    const { outgoing, incoming } = foreignKeysOf(shop, { schema: "public", name: relation })
    return [outgoing.map(({ name }) => name), incoming.map(({ name }) => name)]
  }
  assert.deepEqual(names("orders"), [["orders_customer_id_fkey"], ["order_items_order_id_fkey"]])
  assert.deepEqual(names("customers"), [[], ["orders_customer_id_fkey"]])
  assert.deepEqual(names("v_monthly_revenue"), [[], []])
})

test("foreignKeysOf gives a reference to the same table in both directions", () => {
  const manager = {
    name: "staff_manager_fkey",
    from: { schema: "public", name: "staff" },
    columns: ["manager"],
    to: { schema: "public", name: "staff" },
    referencedColumns: ["id"],
    onUpdate: "no-action",
    onDelete: "no-action",
  } as const
  const elsewhere = { ...manager, from: { schema: "old", name: "staff" } }
  const snapshot = { ...shop, foreignKeys: [manager, elsewhere] }
  assert.deepEqual(foreignKeysOf(snapshot, { schema: "public", name: "staff" }), {
    outgoing: [manager],
    incoming: [manager, elsewhere],
  })
})
