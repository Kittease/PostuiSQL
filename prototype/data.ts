// Mock data for the layout prototype. Nothing here talks to a database.

export type Kind = "int" | "text" | "enum" | "num" | "json" | "ts" | "bool" | "array"

export interface Col {
  name: string
  type: string
  kind: Kind
  pk?: boolean
  fk?: string
  nullable?: boolean
}

export type Cell = string | null

export interface Dataset {
  name: string
  schema: string
  view?: boolean
  estimate: string
  cols: Col[]
  rows: Cell[][]
  indexes: string[]
  referencedBy: string[]
}

let seed = 42
function rnd() {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}
function pick<T>(items: readonly T[]): T {
  return items[Math.floor(rnd() * items.length)] as T
}
function pad(value: number) {
  return String(value).padStart(2, "0")
}

const firstNames = ["Ada", "Linus", "Grace", "Alan", "Margaret", "Dennis", "Barbara", "Ken", "Radia", "Edsger", "Hedy", "Tim"]
const lastNames = ["Lovelace", "Torvalds", "Hopper", "Turing", "Hamilton", "Ritchie", "Liskov", "Thompson", "Perlman", "Dijkstra", "Lamarr", "Berners-Lee"]
const countries = ["FR", "DE", "US", "GB", "ES", "IT", "NL", "SE"]
const skus = ["KB-01", "MS-12", "HD-40", "CB-07", "ST-03", "LP-22", "DK-15", "WC-09"]
const productNames = ["Mechanical keyboard", "Wireless mouse", "Headphones", "USB-C cable", "Laptop stand", "Desk lamp", "Docking station", "Webcam"]
const statuses = ["paid", "paid", "paid", "shipped", "shipped", "pending", "refunded", "cancelled"]

const customers: Cell[][] = []
for (let id = 1; id <= 24; id++) {
  const first = firstNames[(id - 1) % firstNames.length] as string
  const last = lastNames[(id * 5) % lastNames.length] as string
  const tags = rnd() > 0.6 ? "{newsletter,beta}" : rnd() > 0.5 ? "{newsletter}" : "{}"
  customers.push([
    String(id),
    `${first.toLowerCase()}.${last.toLowerCase()}@example.com`,
    `${first} ${last}`,
    pick(countries),
    rnd() > 0.8 ? "true" : "false",
    tags,
    `2025-${pad(1 + Math.floor(rnd() * 12))}-${pad(1 + Math.floor(rnd() * 28))} ${pad(Math.floor(rnd() * 24))}:${pad(Math.floor(rnd() * 60))}`,
  ])
}

const products: Cell[][] = skus.map((sku, index) => [
  String(index + 1),
  sku,
  productNames[index] as string,
  (9 + Math.floor(rnd() * 240) + 0.99).toFixed(2),
  String(Math.floor(rnd() * 400)),
  pick(["input", "audio", "cables", "desk"]),
])

const orders: Cell[][] = []
for (let id = 1064; id >= 1001; id--) {
  const status = pick(statuses)
  const day = 1 + Math.floor(((id - 1001) / 64) * 28)
  const created = `2026-12-${pad(day)} ${pad(Math.floor(rnd() * 24))}:${pad(Math.floor(rnd() * 60))}`
  const shipped = status === "shipped" || status === "refunded" ? `2026-12-${pad(Math.min(30, day + 2))} 09:${pad(Math.floor(rnd() * 60))}` : null
  orders.push([
    String(id),
    String(1 + Math.floor(rnd() * 24)),
    status,
    (20 + rnd() * 480).toFixed(2),
    rnd() > 0.25 ? "EUR" : "USD",
    `{"sku":"${pick(skus)}","qty":${1 + Math.floor(rnd() * 4)}}`,
    shipped,
    created,
  ])
}

const orderItems: Cell[][] = []
for (let id = 1; id <= 40; id++) {
  orderItems.push([
    String(id),
    String(1001 + Math.floor(rnd() * 64)),
    String(1 + Math.floor(rnd() * 8)),
    String(1 + Math.floor(rnd() * 4)),
    (9 + rnd() * 200).toFixed(2),
  ])
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
export const revenueByMonth = [31, 28, 36, 41, 39, 47, 52, 49, 58, 63, 71, 88].map((k, index) => ({
  month: months[index] as string,
  orders: 180 + k * 9 + Math.floor(rnd() * 40),
  revenue: k * 1000 + Math.floor(rnd() * 900),
}))

export const ordersPerDay = Array.from({ length: 60 }, (_, index) =>
  Math.round(30 + index * 0.6 + Math.sin(index / 3) * 9 + rnd() * 8),
)

export const datasets: Record<string, Dataset> = {
  orders: {
    name: "orders",
    schema: "public",
    estimate: "~1.0M",
    cols: [
      { name: "id", type: "bigint", kind: "int", pk: true },
      { name: "customer_id", type: "bigint", kind: "int", fk: "customers" },
      { name: "status", type: "order_status", kind: "enum" },
      { name: "total", type: "numeric(10,2)", kind: "num" },
      { name: "currency", type: "char(3)", kind: "text" },
      { name: "items", type: "jsonb", kind: "json" },
      { name: "shipped_at", type: "timestamptz", kind: "ts", nullable: true },
      { name: "created_at", type: "timestamptz", kind: "ts" },
    ],
    rows: orders,
    indexes: ["orders_pkey  PRIMARY KEY (id)", "orders_customer_id_idx  btree (customer_id)", "orders_created_at_idx  btree (created_at DESC)"],
    referencedBy: ["order_items"],
  },
  customers: {
    name: "customers",
    schema: "public",
    estimate: "12.4k",
    cols: [
      { name: "id", type: "bigint", kind: "int", pk: true },
      { name: "email", type: "citext", kind: "text" },
      { name: "name", type: "text", kind: "text" },
      { name: "country", type: "char(2)", kind: "text" },
      { name: "vip", type: "boolean", kind: "bool" },
      { name: "tags", type: "text[]", kind: "array" },
      { name: "created_at", type: "timestamptz", kind: "ts" },
    ],
    rows: customers,
    indexes: ["customers_pkey  PRIMARY KEY (id)", "customers_email_key  UNIQUE (email)"],
    referencedBy: ["orders"],
  },
  products: {
    name: "products",
    schema: "public",
    estimate: "8",
    cols: [
      { name: "id", type: "bigint", kind: "int", pk: true },
      { name: "sku", type: "text", kind: "text" },
      { name: "name", type: "text", kind: "text" },
      { name: "price", type: "numeric(10,2)", kind: "num" },
      { name: "stock", type: "integer", kind: "int" },
      { name: "category", type: "product_category", kind: "enum" },
    ],
    rows: products,
    indexes: ["products_pkey  PRIMARY KEY (id)", "products_sku_key  UNIQUE (sku)"],
    referencedBy: ["order_items"],
  },
  order_items: {
    name: "order_items",
    schema: "public",
    estimate: "3.2M",
    cols: [
      { name: "id", type: "bigint", kind: "int", pk: true },
      { name: "order_id", type: "bigint", kind: "int", fk: "orders" },
      { name: "product_id", type: "bigint", kind: "int", fk: "products" },
      { name: "quantity", type: "integer", kind: "int" },
      { name: "unit_price", type: "numeric(10,2)", kind: "num" },
    ],
    rows: orderItems,
    indexes: ["order_items_pkey  PRIMARY KEY (id)", "order_items_order_id_idx  btree (order_id)"],
    referencedBy: [],
  },
  v_monthly_revenue: {
    name: "v_monthly_revenue",
    schema: "public",
    view: true,
    estimate: "12",
    cols: [
      { name: "month", type: "text", kind: "text" },
      { name: "orders", type: "bigint", kind: "int" },
      { name: "revenue", type: "numeric", kind: "num" },
    ],
    rows: revenueByMonth.map((row) => [row.month, String(row.orders), `${row.revenue}.00`]),
    indexes: [],
    referencedBy: [],
  },
}

export interface Profile {
  name: string
  scope: "repo" | "user"
  target: string
  readOnly: boolean
}

export const profiles: Profile[] = [
  { name: "shop-local", scope: "repo", target: "localhost:5432/shop", readOnly: false },
  { name: "shop-staging", scope: "repo", target: "staging.internal/shop", readOnly: false },
  { name: "shop-prod", scope: "user", target: "db.example.com/shop", readOnly: true },
]

export interface SchemaNode {
  depth: number
  kind: "schema" | "group" | "table" | "view"
  label: string
  table?: string
  group?: string
  count?: string
}

export const schemaNodes: SchemaNode[] = [
  { depth: 0, kind: "schema", label: "public", group: "public" },
  { depth: 1, kind: "table", label: "customers", table: "customers", group: "public", count: "12.4k" },
  { depth: 1, kind: "table", label: "order_items", table: "order_items", group: "public", count: "3.2M" },
  { depth: 1, kind: "table", label: "orders", table: "orders", group: "public", count: "1.0M" },
  { depth: 1, kind: "table", label: "products", table: "products", group: "public", count: "8" },
  { depth: 1, kind: "view", label: "v_monthly_revenue", table: "v_monthly_revenue", group: "public", count: "view" },
  { depth: 0, kind: "schema", label: "audit", group: "audit" },
  { depth: 1, kind: "table", label: "events", table: "orders", group: "audit", count: "48M" },
]

export interface QueryNode {
  kind: "header" | "snippet" | "report"
  label: string
  id?: string
}

export const queryNodes: QueryNode[] = [
  { kind: "header", label: "repo  ./.postuisql" },
  { kind: "snippet", label: "revenue-by-month.sql", id: "revenue" },
  { kind: "snippet", label: "pending-orders.sql", id: "pending" },
  { kind: "report", label: "sales-dashboard.toml", id: "dashboard" },
  { kind: "header", label: "user  ~/.postuisql" },
  { kind: "snippet", label: "scratch.sql", id: "scratch" },
]

export const snippets: Record<string, { sql: string[]; dataset: string; chart: boolean }> = {
  revenue: {
    sql: [
      "-- Revenue by month for the current year",
      "SELECT to_char(created_at, 'Mon') AS month,",
      "       count(*)                   AS orders,",
      "       sum(total)                 AS revenue",
      "FROM public.orders",
      "WHERE status IN ('paid', 'shipped')",
      "GROUP BY 1",
      "ORDER BY min(created_at);",
    ],
    dataset: "v_monthly_revenue",
    chart: true,
  },
  pending: {
    sql: ["SELECT *", "FROM public.orders", "WHERE status = 'pending'", "ORDER BY created_at DESC;"],
    dataset: "orders",
    chart: false,
  },
  scratch: {
    sql: ["SELECT *", "FROM public.customers", "WHERE vip", "ORDER BY created_at;"],
    dataset: "customers",
    chart: false,
  },
}
