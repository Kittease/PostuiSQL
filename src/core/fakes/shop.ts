import type {
  Column,
  ForeignKey,
  Index,
  RelationDetail,
  RelationKind,
  RowSecurity,
} from "../catalog.ts"
import type { Row, Value } from "../result.ts"
import { computedField, FakeDatabase, type FakeTable } from "./database.ts"

/** The types the shop uses, with their OIDs. Those above 16384 belong to the shop. */
const typeOids: Record<string, number> = {
  boolean: 16,
  bigint: 20,
  integer: 23,
  text: 25,
  "character(2)": 1042,
  "character(3)": 1042,
  "text[]": 1009,
  "timestamp with time zone": 1184,
  numeric: 1700,
  "numeric(10,2)": 1700,
  jsonb: 3802,
  citext: 16390,
  order_status: 16400,
  product_category: 16410,
}

const orderStatus = ["pending", "paid", "shipped", "refunded", "cancelled"]
const productCategory = ["input", "audio", "cables", "desk"]

type ColumnOptions = Partial<Pick<Column, "nullable" | "defaultValue" | "identity" | "generated">>

/** Describes a column of a fake table by its type name, such as `numeric(10,2)`. */
export function fakeColumn(name: string, typeName: string, options: ColumnOptions = {}) {
  const typeOid = typeOids[typeName]
  if (typeOid === undefined) {
    throw new Error(`The fakes have no type ${typeName}.`)
  }
  return {
    name,
    typeOid,
    typeName,
    nullable: options.nullable ?? false,
    defaultValue: options.defaultValue ?? null,
    identity: options.identity ?? null,
    generated: options.generated ?? false,
  }
}

/** What `fakeTable` needs to know. */
export interface FakeTableOptions {
  readonly oid: number
  readonly name: string
  /** Defaults to `public`. */
  readonly schema?: string
  /** Defaults to `table`. */
  readonly kind?: RelationKind
  readonly columns: readonly Omit<Column, "number">[]
  readonly rows: readonly Row[]
  /** The columns of the primary key. Defaults to none. */
  readonly primaryKey?: readonly string[]
  /** The columns of each unique constraint. */
  readonly uniqueKeys?: readonly (readonly string[])[]
  /** The keys of the other indexes, by name. */
  readonly indexes?: Readonly<Record<string, readonly string[]>>
  readonly estimatedRows?: number | null
  /** Defaults to disabled, without any policy. */
  readonly rowSecurity?: RowSecurity
  readonly viewSql?: string
}

/** Builds a table for a fake database, with the indexes behind its keys. */
export function fakeTable(options: FakeTableOptions): FakeTable {
  const { name, schema = "public", uniqueKeys = [] } = options
  const index = (
    indexName: string,
    keys: readonly string[],
    unique: boolean,
    primary: boolean,
  ): Index => ({
    name: indexName,
    unique,
    primary,
    method: "btree",
    keys,
    definition: `CREATE ${unique ? "UNIQUE " : ""}INDEX ${indexName} ON ${schema}.${name} USING btree (${keys.join(", ")})`,
  })
  const primaryKey =
    options.primaryKey === undefined ? null : { name: `${name}_pkey`, columns: options.primaryKey }
  const unique = uniqueKeys.map((columns) => ({
    name: `${name}_${columns.join("_")}_key`,
    columns,
  }))
  const indexes = [
    ...(primaryKey === null ? [] : [index(primaryKey.name, primaryKey.columns, true, true)]),
    ...unique.map((key) => index(key.name, key.columns, true, false)),
    ...Object.entries(options.indexes ?? {}).map(([key, keys]) => index(key, keys, false, false)),
  ]
  const detail: RelationDetail = { indexes, checks: [], triggers: [] }
  return {
    relation: {
      oid: options.oid,
      schema,
      name,
      kind: options.kind ?? "table",
      estimatedRows: options.estimatedRows ?? null,
      columns: options.columns.map((column, position) => ({
        number: position + 1,
        name: column.name,
        typeOid: column.typeOid,
        typeName: column.typeName,
        nullable: column.nullable,
        defaultValue: column.defaultValue,
        identity: column.identity,
        generated: column.generated,
      })),
      primaryKey,
      uniqueKeys: unique,
      rowSecurity: options.rowSecurity ?? { enabled: false, forced: false, policies: [] },
    },
    detail,
    viewSql: options.viewSql ?? null,
    rows: options.rows,
  }
}

function pad(value: number): string {
  return String(value).padStart(2, "0")
}

/** The rows of the prototype, written as the server would. The same at every call. */
function generateRows() {
  let seed = 42
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const below = (limit: number) => Math.floor(random() * limit)
  const pick = (items: readonly string[]) => items[below(items.length)] as string

  const firstNames = "Ada Linus Grace Alan Margaret Dennis Barbara Ken Radia Edsger Hedy Tim".split(
    " ",
  )
  const lastNames =
    "Lovelace Torvalds Hopper Turing Hamilton Ritchie Liskov Thompson Perlman Dijkstra Lamarr Berners-Lee".split(
      " ",
    )
  const countries = ["FR", "DE", "US", "GB", "ES", "IT", "NL", "SE"]
  const catalog = [
    ["KB-01", "Mechanical keyboard"],
    ["MS-12", "Wireless mouse"],
    ["HD-40", "Headphones"],
    ["CB-07", "USB-C cable"],
    ["ST-03", "Laptop stand"],
    ["LP-22", "Desk lamp"],
    ["DK-15", "Docking station"],
    ["WC-09", "Webcam"],
  ] as const
  const skus = catalog.map(([sku]) => sku)
  // Paid and shipped orders are the most common.
  const statuses = [
    "paid",
    "paid",
    "paid",
    "shipped",
    "shipped",
    "pending",
    "refunded",
    "cancelled",
  ]

  const customers: Row[] = []
  for (let id = 1; id <= 24; id++) {
    const first = firstNames[(id - 1) % firstNames.length] as string
    const last = lastNames[(id * 5) % lastNames.length] as string
    const tags = random() > 0.6 ? "{newsletter,beta}" : random() > 0.5 ? "{newsletter}" : "{}"
    customers.push([
      String(id),
      `${first.toLowerCase()}.${last.toLowerCase()}@example.com`,
      `${first} ${last}`,
      pick(countries),
      random() > 0.8 ? "t" : "f",
      tags,
      `2025-${pad(1 + below(12))}-${pad(1 + below(28))} ${pad(below(24))}:${pad(below(60))}:00+00`,
    ])
  }

  const products: Row[] = catalog.map(
    ([sku, name], index): Row => [
      String(index + 1),
      sku,
      name,
      (9 + below(240) + 0.99).toFixed(2),
      String(below(400)),
      pick(productCategory),
    ],
  )

  const orders: Row[] = []
  for (let id = 1064; id >= 1001; id--) {
    const status = pick(statuses)
    const day = 1 + Math.floor(((id - 1001) / 64) * 28)
    const created = `2026-12-${pad(day)} ${pad(below(24))}:${pad(below(60))}:00+00`
    const shipped =
      status === "shipped" || status === "refunded"
        ? `2026-12-${pad(Math.min(30, day + 2))} 09:${pad(below(60))}:00+00`
        : null
    const customer = String(1 + below(24))
    const total = (20 + random() * 480).toFixed(2)
    const currency = random() > 0.25 ? "EUR" : "USD"
    const sku = pick(skus)
    orders.push([
      String(id),
      customer,
      status,
      total,
      currency,
      `{"qty": ${1 + below(4)}, "sku": "${sku}"}`,
      shipped,
      created,
    ])
  }

  const orderItems: Row[] = []
  for (let id = 1; id <= 40; id++) {
    orderItems.push([
      String(id),
      String(1001 + below(64)),
      String(1 + below(8)),
      String(1 + below(4)),
      (9 + random() * 200).toFixed(2),
    ])
  }

  const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")
  const monthlyRevenue: Row[] = [31, 28, 36, 41, 39, 47, 52, 49, 58, 63, 71, 88].map(
    (k, index): Row => [
      months[index] as string,
      String(180 + k * 9 + below(40)),
      `${k * 1000 + below(900)}.00`,
    ],
  )

  const ordersPerDay: Row[] = []
  for (let index = 0; index < 60; index++) {
    const date = new Date(Date.UTC(2026, 10, 1 + index)).toISOString().slice(0, 10)
    const count = Math.round(30 + index * 0.6 + Math.sin(index / 3) * 9 + random() * 8)
    ordersPerDay.push([date, String(count)])
  }

  return { customers, products, orders, orderItems, monthlyRevenue, ordersPerDay }
}

/** How many rows `audit.events` has: enough to scroll through several windows. */
const eventCount = 5000

function generateEvents(): Row[] {
  const actions = ["insert", "update", "update", "delete"]
  const start = Date.UTC(2026, 11, 1)
  const events: Row[] = []
  for (let id = 1; id <= eventCount; id++) {
    const at = new Date(start + id * 60_000).toISOString()
    const action = actions[id % actions.length] as string
    events.push([
      String(id),
      `${at.slice(0, 10)} ${at.slice(11, 19)}+00`,
      id % 7 === 0 ? null : `user-${id % 12}`,
      action,
      `{"table": "orders", "id": ${1001 + (id % 64)}}`,
    ])
  }
  return events
}

/** The SQL of the sample snippets, whose results the fake shop knows. */
export const sampleSql = {
  revenueByMonth: `SELECT to_char(created_at, 'Mon') AS month,
       count(*)                   AS orders,
       sum(total)                 AS revenue
FROM public.orders
WHERE status IN ('paid', 'shipped')
GROUP BY 1
ORDER BY min(created_at);`,
  pendingOrders: `SELECT *
FROM public.orders
WHERE status = 'pending'
ORDER BY created_at DESC;`,
  scratch: `SELECT *
FROM public.customers
WHERE vip
ORDER BY created_at;`,
  revenueThisMonth: `SELECT sum(total) FILTER (WHERE created_at >= date_trunc('month', now())) AS revenue,
       sum(total) FILTER (WHERE created_at < date_trunc('month', now())) AS previous
FROM public.orders
WHERE created_at >= date_trunc('month', now()) - interval '1 month';`,
  ordersPerDay: `SELECT created_at::date AS day, count(*) AS orders
FROM public.orders
GROUP BY 1
ORDER BY 1;`,
}

/**
 * Creates the shop of the prototype: `customers`, `products`, `orders`, `order_items` and the
 * view `v_monthly_revenue` in `public`, and `events` in `audit`.
 *
 * Each call returns its own copy. The estimated counts are those of the prototype, far above the
 * rows that are there, as when the statistics of a server are old.
 */
export function createShopDatabase(): FakeDatabase {
  const rows = generateRows()
  const id = fakeColumn("id", "bigint", { identity: "by-default" })
  const createdAt = fakeColumn("created_at", "timestamp with time zone", { defaultValue: "now()" })
  const reference = (
    from: string,
    column: string,
    to: string,
    onDelete: ForeignKey["onDelete"],
  ): ForeignKey => ({
    name: `${from}_${column}_fkey`,
    from: { schema: "public", name: from },
    columns: [column],
    to: { schema: "public", name: to },
    referencedColumns: ["id"],
    onUpdate: "no-action",
    onDelete,
  })

  const database = new FakeDatabase({
    name: "shop",
    enums: [
      { oid: 16400, schema: "public", name: "order_status", labels: orderStatus },
      { oid: 16410, schema: "public", name: "product_category", labels: productCategory },
    ],
    foreignKeys: [
      reference("orders", "customer_id", "customers", "no-action"),
      reference("order_items", "order_id", "orders", "cascade"),
      reference("order_items", "product_id", "products", "no-action"),
    ],
    tables: [
      fakeTable({
        oid: 16500,
        name: "customers",
        estimatedRows: 12_400,
        primaryKey: ["id"],
        uniqueKeys: [["email"]],
        columns: [
          id,
          fakeColumn("email", "citext"),
          fakeColumn("name", "text"),
          fakeColumn("country", "character(2)"),
          fakeColumn("vip", "boolean", { defaultValue: "false" }),
          fakeColumn("tags", "text[]", { defaultValue: "'{}'::text[]" }),
          createdAt,
        ],
        rows: rows.customers,
      }),
      fakeTable({
        oid: 16510,
        name: "products",
        estimatedRows: 8,
        primaryKey: ["id"],
        uniqueKeys: [["sku"]],
        columns: [
          id,
          fakeColumn("sku", "text"),
          fakeColumn("name", "text"),
          fakeColumn("price", "numeric(10,2)"),
          fakeColumn("stock", "integer", { defaultValue: "0" }),
          fakeColumn("category", "product_category"),
        ],
        rows: rows.products,
      }),
      fakeTable({
        oid: 16520,
        name: "orders",
        estimatedRows: 1_000_000,
        primaryKey: ["id"],
        indexes: {
          orders_customer_id_idx: ["customer_id"],
          orders_created_at_idx: ["created_at DESC"],
        },
        columns: [
          id,
          fakeColumn("customer_id", "bigint"),
          fakeColumn("status", "order_status", { defaultValue: "'pending'::order_status" }),
          fakeColumn("total", "numeric(10,2)"),
          fakeColumn("currency", "character(3)", { defaultValue: "'EUR'::bpchar" }),
          fakeColumn("items", "jsonb"),
          fakeColumn("shipped_at", "timestamp with time zone", { nullable: true }),
          createdAt,
        ],
        rows: rows.orders,
      }),
      fakeTable({
        oid: 16530,
        name: "order_items",
        estimatedRows: 3_200_000,
        primaryKey: ["id"],
        indexes: { order_items_order_id_idx: ["order_id"] },
        columns: [
          id,
          fakeColumn("order_id", "bigint"),
          fakeColumn("product_id", "bigint"),
          fakeColumn("quantity", "integer", { defaultValue: "1" }),
          fakeColumn("unit_price", "numeric(10,2)"),
        ],
        rows: rows.orderItems,
      }),
      fakeTable({
        oid: 16540,
        name: "v_monthly_revenue",
        kind: "view",
        columns: [
          fakeColumn("month", "text", { nullable: true }),
          fakeColumn("orders", "bigint", { nullable: true }),
          fakeColumn("revenue", "numeric", { nullable: true }),
        ],
        rows: rows.monthlyRevenue,
        viewSql: sampleSql.revenueByMonth,
      }),
      fakeTable({
        oid: 16550,
        schema: "audit",
        name: "events",
        estimatedRows: 48_000_000,
        primaryKey: ["id"],
        columns: [
          fakeColumn("id", "bigint", { identity: "always" }),
          fakeColumn("at", "timestamp with time zone", { defaultValue: "now()" }),
          fakeColumn("actor", "text", { nullable: true }),
          fakeColumn("action", "text"),
          fakeColumn("payload", "jsonb", { nullable: true }),
        ],
        rows: generateEvents(),
      }),
    ],
  })

  const month = computedField("month")
  const revenue = computedField("revenue", 1700)
  const lastMonths = rows.monthlyRevenue.slice(-2).map((row) => row[2] as Value)
  database.respond(sampleSql.revenueByMonth, {
    fields: [month, computedField("orders", 20), revenue],
    rows: rows.monthlyRevenue,
  })
  database.respond(sampleSql.revenueThisMonth, {
    fields: [revenue, computedField("previous", 1700)],
    rows: [[lastMonths[1] ?? null, lastMonths[0] ?? null]],
  })
  database.respond(sampleSql.ordersPerDay, {
    fields: [computedField("day", 1082), computedField("orders", 20)],
    rows: rows.ordersPerDay,
  })
  return database
}
