import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createShopDatabase } from "../core/fakes/index.ts"
import type { CatalogSnapshot } from "../core/index.ts"
import { type RelationGraph, relationGraph, withoutRelations } from "./relations.ts"
import { catalogOf } from "./testing.ts"

const shop = createShopDatabase().snapshot()

function graphOf(snapshot: CatalogSnapshot, name: string, depth: number, schema = "public") {
  const graph = relationGraph(snapshot, { schema, name }, depth)
  assert.ok(graph)
  return graph
}

/** Each table as `level name distance`. */
function tables(graph: RelationGraph) {
  return graph.nodes.map(({ relation, level, distance }) => `${level} ${relation.name} ${distance}`)
}

function names(graph: RelationGraph) {
  return graph.foreignKeys.map((foreignKey) => foreignKey.name)
}

describe("relationGraph", () => {
  test("puts what the table references on the left and what references it on the right", () => {
    const graph = graphOf(shop, "orders", 1)
    assert.deepEqual(tables(graph), ["0 orders 0", "-1 customers 1", "1 order_items 1"])
    assert.deepEqual(names(graph), ["orders_customer_id_fkey", "order_items_order_id_fkey"])
  })

  test("goes one foreign key further at each depth, in both directions", () => {
    assert.deepEqual(tables(graphOf(shop, "orders", 0)), ["0 orders 0"])
    assert.deepEqual(tables(graphOf(shop, "orders", 2)), [
      "0 orders 0",
      "-1 customers 1",
      "1 order_items 1",
      "0 products 2",
    ])
    assert.deepEqual(tables(graphOf(shop, "customers", 2)), [
      "0 customers 0",
      "1 orders 1",
      "2 order_items 2",
    ])
  })

  test("has a table alone when no foreign key touches it", () => {
    assert.deepEqual(graphOf(shop, "events", 3, "audit").foreignKeys, [])
    assert.deepEqual(tables(graphOf(shop, "events", 3, "audit")), ["0 events 0"])
  })

  test("is null for a table that is not in the catalog", () => {
    assert.equal(relationGraph(shop, { schema: "audit", name: "orders" }, 1), null)
  })

  test("keeps self-references and several foreign keys between the same tables", () => {
    const snapshot = catalogOf({ people: "id boss_id", trips: "id driver_id guest_id" }, [
      "people.boss_id > people.id",
      "trips.driver_id > people.id",
      "trips.guest_id > people.id",
    ])
    const graph = graphOf(snapshot, "people", 1)
    assert.deepEqual(tables(graph), ["0 people 0", "1 trips 1"])
    assert.deepEqual(names(graph), ["people_boss_id", "trips_driver_id", "trips_guest_id"])
  })

  test("has a table once when two paths lead to it, with all its foreign keys", () => {
    const snapshot = catalogOf({ a: "id b_id c_id", b: "id c_id", c: "id a_id" }, [
      "a.c_id > c.id",
      "a.b_id > b.id",
      "b.c_id > c.id",
      "c.a_id > a.id",
    ])
    const graph = graphOf(snapshot, "a", 5)
    // In the order of the columns of `a`, not of the constraints.
    assert.deepEqual(tables(graph), ["0 a 0", "-1 b 1", "-1 c 1"])
    assert.equal(graph.foreignKeys.length, 4)
  })

  test("tells apart names that look the same once joined", () => {
    const snapshot = catalogOf({ "a.b": "id", b: "id" }, [])
    const relations = snapshot.relations.map((relation) =>
      relation.name === "b" ? { ...relation, schema: "public.a" } : relation,
    )
    const graph = relationGraph({ ...snapshot, relations }, { schema: "public.a", name: "b" }, 1)
    assert.equal(graph?.nodes[0]?.relation.schema, "public.a")
  })

  test("ignores a foreign key to a table that is not in the catalog", () => {
    const relations = shop.relations.filter((relation) => relation.name !== "customers")
    const graph = graphOf({ ...shop, relations }, "orders", 1)
    assert.deepEqual(tables(graph), ["0 orders 0", "1 order_items 1"])
    assert.deepEqual(names(graph), ["order_items_order_id_fkey"])
  })
})

describe("withoutRelations", () => {
  test("removes a table and those that only it linked to the centre", () => {
    const graph = withoutRelations(graphOf(shop, "orders", 2), new Set(["public.order_items"]))
    assert.deepEqual(tables(graph), ["0 orders 0", "-1 customers 1"])
    assert.deepEqual(names(graph), ["orders_customer_id_fkey"])
  })
})
