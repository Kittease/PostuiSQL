import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { timeLimit } from "../../test/helpers/speed.ts"
import { createShopDatabase } from "../core/fakes/index.ts"
import type { CatalogSnapshot } from "../core/index.ts"
import { type RelationGraph, relationGraph, relationKey } from "./relations.ts"
import { layoutRelations, type RelationEdge, type RelationsLayout } from "./relations-layout.ts"
import type { Box, Point } from "./routes.ts"
import { catalogOf, renderLayout } from "./testing.ts"

interface Area {
  readonly columns: number
  readonly rows: number
}

const shop = createShopDatabase().snapshot()

/** The foreign keys of the development database. */
const seed = catalogOf(
  {
    customers: "id external_id email name country vip tags preferences birth_date created_at",
    products: "id sku name category price price_with_tax stock",
    orders: "id customer_id status total currency details shipped_at created_at updated_at",
    order_items: "id order_id product_id quantity unit_price line_total",
    order_lines: "order_id line_number product_id quantity unit_price",
    order_line_returns: "id order_id line_number reason returned_at",
  },
  [
    "orders.customer_id > customers.id",
    "order_items.order_id > orders.id",
    "order_items.product_id > products.id",
    "order_lines.order_id > orders.id",
    "order_lines.product_id > products.id",
    "order_line_returns.order_id,line_number > order_lines.order_id,line_number",
  ],
)

/** References to itself, two between the same tables, one in each direction, and a triangle. */
const travel = catalogOf(
  {
    people: "id name boss_id home_id",
    trips: "id driver_id guest_id city_id",
    cities: "id mayor_id name",
  },
  [
    "people.boss_id > people.id",
    "people.home_id > cities.id",
    "trips.driver_id > people.id",
    "trips.guest_id > people.id",
    "trips.city_id > cities.id",
    "cities.mayor_id > people.id",
  ],
)

/** A table that forty others reference. */
const popular = catalogOf(
  Object.fromEntries([
    ["users", "id name"],
    ...Array.from({ length: 40 }, (_, index) => [`t${index}`, "id user_id note"]),
  ]),
  Array.from({ length: 40 }, (_, index) => `t${index}.user_id > users.id`),
)

function graphOf(snapshot: CatalogSnapshot, name: string, depth: number): RelationGraph {
  const graph = relationGraph(snapshot, { schema: "public", name }, depth)
  assert.ok(graph)
  return graph
}

function contains(box: Box, { x, y }: Point): boolean {
  return x >= box.x && x < box.x + box.columns && y >= box.y && y < box.y + box.rows
}

/** The cells of an edge, from its start, with the ways it passes: `h`, `v`, or `hv` in a corner. */
function cellsOf(edge: RelationEdge): Map<string, string> {
  const cells = new Map<string, string>()
  for (const { from, to } of edge.segments) {
    const way = from.y === to.y ? "h" : "v"
    const [stepX, stepY] = [Math.sign(to.x - from.x), Math.sign(to.y - from.y)]
    for (let { x, y } = from; ; x += stepX, y += stepY) {
      const ways = cells.get(`${x},${y}`) ?? ""
      cells.set(`${x},${y}`, ways.includes(way) ? ways : ways + way)
      if (x === to.x && y === to.y) {
        break
      }
    }
  }
  return cells
}

/** Checks all that a layout promises, whatever the graph and the area. */
function assertValid(graph: RelationGraph, layout: RelationsLayout, area: Area) {
  const { boxes, edges } = layout
  assert.equal(boxes.length + layout.hiddenRelations.length, graph.nodes.length)
  assert.deepEqual(boxes[0]?.relation.name, graph.nodes[0]?.relation.name)

  boxes.forEach((box, index) => {
    assert.ok(box.x >= 0 && box.x + box.columns <= area.columns, `${box.title} is too wide`)
    assert.ok(box.y >= 0 && box.y + box.rows <= area.rows, `${box.title} is too tall`)
    assert.ok(box.listed.length <= box.rows - 2, `${box.title} lists too many columns`)
    const node = graph.nodes.find(
      (item) => relationKey(item.relation) === relationKey(box.relation),
    )
    assert.equal(box.listed.length + box.hiddenColumns, node?.relation.columns.length)
    for (const other of boxes.slice(index + 1)) {
      const apart =
        box.x + box.columns <= other.x ||
        other.x + other.columns <= box.x ||
        box.y + box.rows <= other.y ||
        other.y + other.rows <= box.y
      assert.ok(apart, `${box.title} overlaps ${other.title}`)
      assert.equal(Math.sign(box.x - other.x), Math.sign(box.level - other.level))
    }
  })

  const boxOf = (ref: Parameters<typeof relationKey>[0]) =>
    boxes.find((box) => relationKey(box.relation) === relationKey(ref))
  const shown = graph.foreignKeys.filter(({ from, to }) => boxOf(from) && boxOf(to))
  const known = [...edges.map((edge) => edge.foreignKey), ...layout.hiddenForeignKeys]
  assert.deepEqual(known.map((key) => key.name).sort(), shown.map((key) => key.name).sort())

  const cells = edges.map(cellsOf)
  edges.forEach(({ foreignKey, segments }, index) => {
    const { name } = foreignKey
    segments.forEach(({ from, to }, position) => {
      assert.ok((from.x === to.x) !== (from.y === to.y), `${name} is not made of straight lines`)
      const next = segments[position + 1]
      assert.ok(next === undefined || (next.from.x === to.x && next.from.y === to.y), name)
    })
    for (const cell of cells[index]?.keys() ?? []) {
      const [x = 0, y = 0] = cell.split(",").map(Number)
      assert.ok(x >= 0 && x < area.columns && y >= 0 && y < area.rows, `${name} leaves the area`)
      for (const box of boxes) {
        assert.ok(!contains(box, { x, y }), `${name} crosses ${box.title}`)
      }
    }

    // Each end is beside the row of its column, or of the "… more" one, and the arrow is straight.
    const ends = [
      [foreignKey.from, foreignKey.columns[0], segments[0]?.from],
      [foreignKey.to, foreignKey.referencedColumns[0], segments.at(-1)?.to],
    ] as const
    for (const [ref, column, point] of ends) {
      const box = boxOf(ref)
      assert.ok(box && point)
      assert.ok(point.x === box.x - 1 || point.x === box.x + box.columns, `${name} is not attached`)
      const row = point.y - box.y - 1
      assert.ok(row >= 0 && row < box.rows - 2, `${name} is not attached`)
      const listed = box.listed.some((item) => item.name === column)
      assert.equal(box.listed[row]?.name, listed ? column : undefined, `${name} is on a wrong row`)
    }
    const last = segments.at(-1)
    assert.equal(last?.from.y, last?.to.y, `${name} does not arrive straight`)
  })

  // Two lines without a common end only meet at a right angle, and never on an arrow.
  const portsOf = ({ segments }: RelationEdge) => [segments[0]?.from.y, segments.at(-1)?.to.y]
  edges.forEach((edge, index) => {
    for (let other = index + 1; other < edges.length; other++) {
      const second = edges[other] as RelationEdge
      const [a, b] = [edge.foreignKey, second.foreignKey]
      const [aRows, bRows] = [portsOf(edge), portsOf(second)]
      const related =
        (relationKey(a.from) === relationKey(b.from) && aRows[0] === bRows[0]) ||
        (relationKey(a.to) === relationKey(b.to) && aRows[1] === bRows[1])
      if (related) {
        continue
      }
      for (const [cell, ways] of cells[index] ?? []) {
        const others = cells[other]?.get(cell)
        const crossing = ways.length === 1 && others?.length === 1 && ways !== others
        assert.ok(others === undefined || crossing, `${a.name} and ${b.name} mix at ${cell}`)
      }
    }
  })
}

/** Lays out, checks the result and returns it. */
function layOut(graph: RelationGraph, columns: number, rows: number): RelationsLayout {
  const layout = layoutRelations(graph, { columns, rows })
  assertValid(graph, layout, { columns, rows })
  return layout
}

function draw(graph: RelationGraph, columns: number, rows: number): string {
  return `\n${renderLayout(layOut(graph, columns, rows), { columns, rows })}\n`
}

function titles(layout: RelationsLayout): string[] {
  return layout.boxes.map((box) => box.title)
}

describe("layoutRelations", () => {
  test("puts what a table references on its left and what references it on its right", () => {
    assert.equal(
      draw(graphOf(shop, "orders", 1), 80, 24),
      `
                                                            ╭─ order_items ─╮
                              ╭─ orders ───────╮            │ id         pk │
  ╭─ customers ──╮            │ id          pk │◀───────────│ order_id   fk │
  │ id        pk │◀───────────│ customer_id fk │            │ … 3 more      │
  │ … 6 more     │            │ status         │            ╰───────────────╯
  ╰──────────────╯            │ total          │
                              │ currency       │
                              │ items          │
                              │ shipped_at     │
                              │ created_at     │
                              ╰────────────────╯
`,
    )
  })

  test("fits a smaller layout in 60x15, without the farthest column", () => {
    const graph = graphOf(seed, "orders", 2)
    assert.equal(
      draw(graph, 60, 15),
      `
                    ╭─ orders ───────╮    ╭─ order_items ──╮
╭─ customers ──╮    │ id          pk │◀╮  │ id          pk │
│ id        pk │◀───│ customer_id fk │ ├──│ order_id    fk │
│ … 9 more     │    │ status         │ │╭─│ product_id  fk │
╰──────────────╯    │ total          │ ││ │ … 3 more       │
                    │ currency       │ ││ ╰────────────────╯
                    │ details        │ ││
                    │ shipped_at     │ ││ ╭─ order_lines ──╮
                    │ … 2 more       │ ╰┼─│ order_id pk fk │
                    ╰────────────────╯ ╭┼─│ product_id  fk │
                                       ││ │ … 3 more       │
                    ╭─ products ─────╮ ││ ╰────────────────╯
                    │ id          pk │◀┴╯
                    │ … 6 more       │
                    ╰────────────────╯
`,
    )
    const hidden = layOut(graph, 60, 15).hiddenRelations
    assert.deepEqual(hidden, [{ schema: "public", name: "order_line_returns" }])
  })

  test("shows two levels when there is room", () => {
    const graph = graphOf(seed, "orders", 2)
    assert.equal(
      draw(graph, 160, 50),
      `
                                                                                  ╭─ order_items ──╮
                                                    ╭─ orders ───────╮            │ id          pk │
                        ╭─ customers ──╮            │ id          pk │◀─────────┬─│ order_id    fk │
                        │ id        pk │◀───────────│ customer_id fk │ ╭────────┼─│ product_id  fk │
                        │ … 9 more     │            │ status         │ │        │ │ … 3 more       │
                        ╰──────────────╯            │ total          │ │        │ ╰────────────────╯
                                                    │ currency       │ │        │                               ╭─ order_line_returns ─╮
                                                    │ details        │ │        │ ╭─ order_lines ──╮            │ id                pk │
                                                    │ shipped_at     │ │        ╰─│ order_id pk fk │◀───────────│ order_id          fk │
                                                    │ created_at     │ │          │ line_number    │            │ line_number       fk │
                                                    │ updated_at     │ ├──────────│ product_id  fk │            │ … 2 more             │
                                                    ╰────────────────╯ │          │ … 2 more       │            ╰──────────────────────╯
                                                                       │          ╰────────────────╯
                                                    ╭─ products ─────╮ │
                                                    │ id          pk │◀╯
                                                    │ … 6 more       │
                                                    ╰────────────────╯
`,
    )
    assert.deepEqual(layOut(graph, 160, 50).hiddenRelations, [])
    assert.deepEqual(layOut(graph, 80, 24).hiddenRelations, [])
  })

  test("draws self-references and two foreign keys between the same tables", () => {
    const graph = graphOf(travel, "people", 1)
    const layout = layOut(graph, 80, 24)
    assert.deepEqual(layout.hiddenForeignKeys, [])
    assert.equal(layout.edges.length, 6)
    assert.equal(
      draw(graph, 80, 24),
      `
                                                            ╭─ trips ──────╮
                                ╭─ people ─────╮            │ id        pk │
                              ╭▶│ id        pk │◀┬────────┬─│ driver_id fk │
                              │ │ name         │ │        ╰─│ guest_id  fk │
    ╭─ cities ─────╮          │ │ boss_id   fk │─╯╭─────────│ city_id   fk │
    │ id        pk │◀────────┬┼─│ home_id   fk │  │         ╰──────────────╯
    │ mayor_id  fk │─────────┼╯ ╰──────────────╯  │
    │ name         │         │                    │
    ╰──────────────╯         ╰────────────────────╯
`,
    )
  })

  test("draws foreign keys between tables of the same column", () => {
    assert.equal(
      draw(graphOf(travel, "trips", 1), 60, 15),
      `
                                    ╭─ trips ──────╮
        ╭─ people ─────╮            │ id        pk │
        │ id        pk │◀┬┬───────┬─│ driver_id fk │
        │ name         │ ││       ╰─│ guest_id  fk │
        │ boss_id   fk │─╯│╭────────│ city_id   fk │
        │ home_id   fk │─╮││        ╰──────────────╯
        ╰──────────────╯ │││
                         │││
        ╭─ cities ─────╮ │││
        │ id        pk │◀┴┼╯
        │ mayor_id  fk │──╯
        │ name         │
        ╰──────────────╯
`,
    )
  })

  test("lists fewer columns before it hides tables", () => {
    const wide = catalogOf(
      { a: "id b_id c1 c2 c3 c4 c5 c6 c7 c8", b: "id", c: "id a_id b_id", d: "id a_id" },
      ["a.b_id > b.id", "c.a_id > a.id", "c.b_id > b.id", "d.a_id > a.id"],
    )
    const graph = graphOf(wide, "a", 1)
    const heights = [40, 10, 8, 7].map((rows) => {
      const layout = layOut(graph, 80, rows)
      return `${titles(layout).join("")} ${layout.boxes.map((box) => box.listed.length).join()}`
    })
    assert.deepEqual(heights, ["abcd 10,1,3,2", "abcd 6,1,3,2", "abcd 4,1,2,1", "abc 3,1,3"])
  })

  test("hides the last tables of a column that is too tall, unless given more rows", () => {
    const graph = graphOf(popular, "users", 1)
    const short = layOut(graph, 160, 50)
    assert.equal(short.boxes.length, 1 + 12)
    assert.equal(short.hiddenRelations.length, 28)
    const tall = layOut(graph, 160, 200)
    assert.deepEqual(tall.hiddenRelations, [])
    assert.deepEqual(tall.hiddenForeignKeys, [])
  })

  test("hides hundreds of tables without starting again for each one", () => {
    const names = Array.from({ length: 400 }, (_, index) => `t${index}`)
    const crowd = catalogOf(
      Object.fromEntries([["users", "id name"], ...names.map((name) => [name, "id user_id note"])]),
      names.map((name) => `${name}.user_id > users.id`),
    )
    const graph = graphOf(crowd, "users", 1)
    const start = performance.now()
    const layout = layoutRelations(graph, { columns: 124, rows: 38 })
    const time = performance.now() - start
    // It took more than two seconds when the tables were removed one at a time.
    assert.ok(time < timeLimit(500), `it took ${time.toFixed(0)} ms`)
    assertValid(graph, layout, { columns: 124, rows: 38 })
    assert.equal(layout.boxes.length, 1 + 9)
    assert.equal(layout.hiddenRelations.length, 391)
  })

  test("keeps the centre alone in a very small area, and nothing in a smaller one", () => {
    const graph = graphOf(seed, "orders", 2)
    assert.deepEqual(titles(layOut(graph, 20, 5)), ["orders"])
    for (const [columns, rows] of [
      [15, 5],
      [20, 2],
      [0, 0],
    ] as const) {
      const layout = layoutRelations(graph, { columns, rows })
      assert.deepEqual([layout.boxes, layout.edges], [[], []])
      assert.equal(layout.hiddenRelations.length, 6)
    }
  })

  test("ends lines on the last row when their columns do not fit", () => {
    const keys = ["b_id", "c_id", "d_id", "e_id"]
    const tables = { a: `id ${keys.join(" ")}`, b: "id", c: "id", d: "id", e: "id" }
    const catalog = catalogOf(
      tables,
      keys.map((key) => `a.${key} > ${key.slice(0, 1)}.id`),
    )
    // Four boxes of three rows and the gaps between them leave the centre as tall as it wants...
    const [center] = layOut(graphOf(catalog, "a", 1), 60, 15).boxes
    assert.equal(center?.hiddenColumns, 0)
    // ... but here it has two rows inside: one column, and the row of the others.
    const [small] = layOut(graphOf(catalog, "a", 1), 60, 4).boxes
    assert.deepEqual([small?.listed.length, small?.hiddenColumns, small?.rows], [1, 4, 4])
  })

  test("tells the schema of tables that are not in that of the centre", () => {
    const relations = shop.relations.map((relation) =>
      relation.name === "customers" ? { ...relation, schema: "crm" } : relation,
    )
    const foreignKeys = shop.foreignKeys.map((key) =>
      key.to.name === "customers" ? { ...key, to: { ...key.to, schema: "crm" } } : key,
    )
    const graph = graphOf({ ...shop, relations, foreignKeys }, "orders", 1)
    assert.deepEqual(titles(layOut(graph, 100, 20)), ["orders", "crm.customers", "order_items"])
  })

  test("measures names in cells", () => {
    const catalog = catalogOf({ 注文: "id 顧客番号の長い名前", 顧客: "id" }, [
      "注文.顧客番号の長い名前 > 顧客.id",
    ])
    const [center] = layOut(graphOf(catalog, "注文", 1), 100, 20).boxes
    // Two borders, a space on each side, 18 cells of name and the mark of the foreign key.
    assert.equal(center?.columns, 25)
  })

  test("keeps its promises on random graphs, in areas of any size", () => {
    let state = 7
    const below = (limit: number) => {
      state = (state * 1664525 + 1013904223) % 2 ** 32
      return Math.floor((state / 2 ** 32) * limit)
    }
    let hidden = 0
    let drawn = 0
    for (let round = 0; round < 150; round++) {
      const names = Array.from({ length: 1 + below(12) }, (_, index) => `t${index}`)
      const columns = new Map(
        names.map((name) => {
          const others = Array.from({ length: 1 + below(8) }, (_, index) => `c${index}`)
          return [name, ["id", ...others]] as const
        }),
      )
      const pick = (items: readonly string[]) => items[below(items.length)] as string
      const references = new Set<string>()
      for (let count = 1 + below(names.length * 2); count > 0; count--) {
        const [from, to] = [pick(names), pick(names)]
        const target = below(5) === 0 ? pick(columns.get(to) ?? []) : "id"
        references.add(`${from}.${pick(columns.get(from) ?? [])} > ${to}.${target}`)
      }
      const tables = Object.fromEntries([...columns].map(([name, list]) => [name, list.join(" ")]))
      const graph = graphOf(catalogOf(tables, [...references]), "t0", 1 + below(3))
      for (const [width, height] of [
        [160, 50],
        [80, 24],
        [60, 15],
        [30, 8],
      ] as const) {
        const layout = layOut(graph, width, height)
        hidden += layout.hiddenForeignKeys.length
        drawn += layout.edges.length
      }
    }
    // Some of these graphs have no solution, but nearly all lines must be there.
    assert.ok(drawn > 1000 && hidden < drawn / 100, `${hidden} hidden, ${drawn} drawn`)
  })
})
