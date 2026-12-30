import assert from "node:assert/strict"
import { test } from "node:test"
import { createShopDatabase } from "../../core/fakes/shop.ts"
import type { Assignment, InsertChange, Value } from "../../core/index.ts"
import { missingColumns } from "./required.ts"

const { relations } = createShopDatabase().snapshot()

const orders = (values: Record<string, Value>): InsertChange => ({
  kind: "insert",
  id: "change-1",
  relation: { schema: "public", name: "orders" },
  values: Object.entries(values).map(
    ([column, value]): Assignment => ({ column, to: { kind: "value", value } }),
  ),
})

test("a new row needs what has no default and cannot be NULL", () => {
  assert.deepEqual(missingColumns(orders({}), relations), ["customer_id", "total", "items"])
  assert.deepEqual(missingColumns(orders({ total: "1", customer_id: "2" }), relations), ["items"])
  // An empty text is a value.
  assert.deepEqual(
    missingColumns(orders({ total: "1", customer_id: "2", items: "" }), relations),
    [],
  )
})

test("NULL is no value for a column that refuses it, even with a default", () => {
  const values = { total: "1", customer_id: "2", items: "{}", status: null, shipped_at: null }
  assert.deepEqual(missingColumns(orders(values), relations), ["status"])
})

test("nothing is known to be missing in a table that was not read", () => {
  assert.deepEqual(missingColumns(orders({}), []), [])
})
