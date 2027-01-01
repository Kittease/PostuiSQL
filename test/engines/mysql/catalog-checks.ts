// The catalog of the seed, which must be the same for MySQL and for MariaDB. Each server is compared
// with the texts below, so that the two can run in different jobs.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { auditOf } from "../../../scripts/mysql.ts"
import type { DevelopmentServer } from "../../../scripts/servers.ts"
import type {
  CatalogService,
  CatalogSnapshot,
  Column,
  Connection,
  Dialect,
  Relation,
} from "../../../src/core/index.ts"
import { openConnection } from "../../../src/engines/mysql/client/connection.ts"
import { same } from "../../helpers/connection.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { timeLimit } from "../../helpers/speed.ts"

/** What is checked, and what only this server has. */
export interface CatalogChecks {
  readonly server: DevelopmentServer
  readonly dialect: Dialect
  readonly catalog: () => CatalogService
  /** The tables that the other server does not have. */
  readonly ownTables: readonly string[]
  /** The indexes that the other server does not have. */
  readonly ownIndexes: readonly string[]
  /** The names of the checks, which the servers choose: each is beside its table. */
  readonly checkNames: readonly string[]
}

/** The names of the two databases of a copy are not those of the seed. */
type Renamed = (text: string) => string

// Name, type, then what is special about it.
const tables: readonly string[] = [
  `table shop.Odd Names, pk PRIMARY (Id)
  Id int not null
  order text
  with space text
  with "quotes" text
  with \`backquotes\` text
  été text`,
  `table shop.customers, pk PRIMARY (id), unique email (email), unique external_id (external_id)
  id bigint not null identity by-default
  external_id char(36) not null
  email varchar(255) not null
  name varchar(100) not null
  country char(2) not null
  vip boolean not null default 0
  tags json not null default json_array()
  preferences json
  birth_date date
  created_at timestamp not null default CURRENT_TIMESTAMP
  updated_at timestamp not null default CURRENT_TIMESTAMP`,
  `table shop.newsletter_signups
  email varchar(255)
  source varchar(20)
  signed_up_at timestamp`,
  `table shop.order_items, pk PRIMARY (id)
  id bigint not null identity by-default
  order_id bigint not null
  product_id int not null
  quantity int not null
  unit_price decimal(10,2) not null
  line_total decimal(12,2) generated`,
  `table shop.order_line_returns, pk PRIMARY (id)
  id bigint not null identity by-default
  order_id bigint not null
  line_number int not null
  reason text
  returned_at timestamp not null`,
  `table shop.order_lines, pk PRIMARY (order_id, line_number)
  order_id bigint not null
  line_number int not null
  product_id int not null
  quantity int not null
  unit_price decimal(10,2) not null`,
  `table shop.orders, pk PRIMARY (id)
  id bigint not null identity by-default
  customer_id bigint not null
  status enum('pending','paid','shipped','refunded','cancelled') not null default 'pending'
  total decimal(10,2) not null
  currency char(3) not null default 'EUR'
  details json not null default json_object()
  shipped_at timestamp
  created_at timestamp not null default CURRENT_TIMESTAMP
  updated_at timestamp not null default CURRENT_TIMESTAMP`,
  `table shop.products, pk PRIMARY (id), unique sku (sku)
  id int not null identity by-default
  sku varchar(20) not null
  name varchar(100) not null
  category enum('input','audio','cables','desk') not null
  price decimal(10,2) not null
  price_with_tax decimal(10,2) generated
  stock int not null default 0
  handling_time time not null default '24:00:00'
  thumbnail blob
  description text`,
  `table shop.type_samples, pk PRIMARY (id)
  id int not null
  label varchar(20) not null
  a_tinyint tinyint
  a_smallint smallint
  a_mediumint mediumint
  a_bigint bigint
  an_unsigned_bigint bigint unsigned
  a_float float
  a_double double
  a_decimal decimal(38,9)
  a_boolean boolean
  some_bits bit(12)
  a_char char(5)
  a_varchar varchar(20)
  a_text text
  a_binary binary(4)
  a_varbinary varbinary(20)
  a_blob blob
  a_date date
  a_time time(6)
  a_datetime datetime(6)
  a_timestamp timestamp(6)
  a_year year
  an_enum enum('pending','paid','shipped','refunded','cancelled')
  a_set set('red','green','blue','with space')
  a_json json
  a_point point`,
  `view shop.v_monthly_revenue
  month varchar(7)
  orders bigint not null default 0
  revenue decimal(32,2)`,
]

const foreignKeys: readonly string[] = [
  "order_items_order_id_fkey: shop.order_items (order_id) -> shop.orders (id), no-action, cascade",
  "order_items_product_id_fkey: shop.order_items (product_id) -> shop.products (id), no-action, no-action",
  "order_line_returns_order_id_line_number_fkey: shop.order_line_returns (order_id, line_number) -> shop.order_lines (order_id, line_number), no-action, no-action",
  "order_lines_order_id_fkey: shop.order_lines (order_id) -> shop.orders (id), no-action, cascade",
  "order_lines_product_id_fkey: shop.order_lines (product_id) -> shop.products (id), no-action, no-action",
  "orders_customer_id_fkey: shop.orders (customer_id) -> shop.customers (id), no-action, no-action",
]

const indexes: readonly string[] = [
  "customers: PRIMARY KEY (id)",
  "customers: CREATE UNIQUE INDEX email ON shop.customers (email)",
  "customers: CREATE UNIQUE INDEX external_id ON shop.customers (external_id)",
  "order_items: PRIMARY KEY (id)",
  "order_items: CREATE INDEX order_items_order_id_idx ON shop.order_items (order_id)",
  "order_items: CREATE INDEX order_items_product_id_fkey ON shop.order_items (product_id)",
  "orders: PRIMARY KEY (id)",
  "orders: CREATE INDEX orders_created_at_idx ON shop.orders (created_at DESC)",
  "orders: CREATE INDEX orders_customer_id_idx ON shop.orders (customer_id)",
  "products: PRIMARY KEY (id)",
  "products: CREATE UNIQUE INDEX sku ON shop.products (sku)",
]

const checks: readonly string[] = [
  "customers: CHECK (`email` like '%_@_%')",
  "order_items: CHECK (`quantity` > 0)",
  "products: CHECK (`price` >= 0)",
]

const triggers: readonly string[] = [
  "orders_record_delete AFTER DELETE",
  "orders_record_insert AFTER INSERT",
  "orders_record_update AFTER UPDATE",
  "orders_set_updated_at BEFORE UPDATE",
]

function describeColumn(column: Column): string {
  const { name, typeName, nullable, identity, generated, defaultValue } = column
  return [
    `  ${name} ${typeName}`,
    ...(nullable ? [] : ["not null"]),
    ...(identity === null ? [] : [`identity ${identity}`]),
    ...(generated ? ["generated"] : []),
    ...(defaultValue === null ? [] : [`default ${defaultValue}`]),
  ].join(" ")
}

function describeRelation(relation: Relation, renamed: Renamed): string {
  const { kind, schema, name, primaryKey, uniqueKeys, columns } = relation
  const head = [
    `${kind} ${renamed(schema)}.${name}`,
    ...(primaryKey === null ? [] : [`pk ${primaryKey.name} (${primaryKey.columns.join(", ")})`]),
    ...uniqueKeys.map((key) => `unique ${key.name} (${key.columns.join(", ")})`),
  ].join(", ")
  return [head, ...columns.map(describeColumn)].join("\n")
}

/** Declares the checks of the catalog of a server. Call it once, at the top of a file. */
export function checkCatalog(given: CatalogChecks): void {
  const { server, dialect, ownTables, ownIndexes, checkNames } = given
  const db = createDatabaseOn(server)
  const audit = auditOf(db.name)
  // The name of the second database starts with the one of the first.
  const renamed: Renamed = (text) =>
    text.replaceAll(audit, "shop_audit").replaceAll(db.name, "shop")

  /** Gives a connection to the copy, and a catalog that has read nothing yet. */
  const connected = async (
    use: (connection: Connection, catalog: CatalogService) => Promise<void>,
    readOnly = false,
  ) => {
    const port = Number(new URL(db.url).port)
    const connection = await openConnection(
      {
        host: "127.0.0.1",
        port,
        database: db.name,
        user: "postuisql",
        sslMode: "prefer",
        sslRootCert: null,
        readOnly,
      },
      "postuisql",
      { dialect, allowCleartextPassword: false, timeoutMs: 60_000 },
    )
    try {
      await use(connection, given.catalog())
    } finally {
      await connection.close()
    }
  }

  const find = (snapshot: CatalogSnapshot, name: string): Relation => {
    const found = snapshot.relations.find(
      (relation) => relation.schema === db.name && relation.name === name,
    )
    assert.ok(found, `${name} is not in the snapshot`)
    return found
  }

  describe("the catalog of the seed", () => {
    test("is the same neutral model for MySQL and MariaDB", async () => {
      await connected(async (connection, catalog) => {
        const snapshot = await catalog.snapshot(connection)
        same(snapshot.database, db.name)
        same<readonly string[]>(snapshot.searchPath, [db.name])
        same(snapshot.enums.length, 0)
        const own = snapshot.relations.filter(({ schema }) => schema === db.name)
        same<readonly string[]>(
          own
            .filter(({ name }) => !ownTables.includes(name))
            .map((relation) => describeRelation(relation, renamed)),
          tables,
        )
        same<readonly string[]>(
          own.map(({ name }) => name).filter((name) => ownTables.includes(name)),
          ownTables,
        )
        same<readonly string[]>(
          snapshot.relations
            .filter(({ schema }) => schema === audit)
            .map((relation) => describeRelation(relation, renamed).split("\n")[0] ?? ""),
          ["table shop_audit.events, pk PRIMARY (id)"],
        )
        same<readonly string[]>(
          snapshot.foreignKeys
            .filter(({ from }) => from.schema === db.name)
            .map(({ name, from, columns, to, referencedColumns, onUpdate, onDelete }) => {
              const target = `${to.schema}.${to.name} (${referencedColumns.join(", ")})`
              const source = `${from.schema}.${from.name} (${columns.join(", ")})`
              return renamed(`${name}: ${source} -> ${target}, ${onUpdate}, ${onDelete}`)
            }),
          foreignKeys,
        )
      })
    })

    test("lists the databases as schemas, those of the system last", async () => {
      await connected(async (connection, catalog) => {
        const { schemas, relations } = await catalog.snapshot(connection)
        assert.ok(schemas.some(({ name, system }) => name === db.name && !system))
        assert.ok(schemas.some(({ name, system }) => name === audit && !system))
        same<readonly string[]>(
          schemas.filter(({ system }) => system).map(({ name }) => name),
          ["information_schema", "mysql", "performance_schema", "sys"],
        )
        for (const { name, system } of schemas) {
          same(dialect.isSystemSchema(name), system)
        }
        const first = schemas.findIndex(({ system }) => system)
        assert.ok(schemas.slice(first).every(({ system }) => system))
        assert.ok(relations.some(({ schema }) => schema === "information_schema"))
      })
    })

    test("gives the numbers and the types of the results", async () => {
      await connected(async (connection, catalog) => {
        const snapshot = await catalog.snapshot(connection)
        for (const name of ["type_samples", "orders", "customers", "Odd Names"]) {
          const relation = find(snapshot, name)
          const sql = `SELECT * FROM ${dialect.relationName({ schema: db.name, name })} LIMIT 1`
          const [result] = await connection.query(sql)
          for (const [index, column] of relation.columns.entries()) {
            const field = result?.fields[index]
            same(field?.name, column.name)
            same(field?.tableOid, relation.oid)
            same(field?.columnNumber, column.number)
            same(field?.typeOid, column.typeOid)
          }
        }
      })
    })

    test("estimates the rows of the tables, not those of the views", async () => {
      // The statistics of the copy are counted now, and not when the server finds the time.
      db.run("ANALYZE TABLE orders")
      await connected(async (connection, catalog) => {
        const snapshot = await catalog.snapshot(connection)
        const count = find(snapshot, "orders").estimatedRows ?? 0
        assert.ok(count > 15_000 && count < 25_000, String(count))
        same(find(snapshot, "v_monthly_revenue").estimatedRows, null)
      })
    })

    // Here and not on the servers of `useLoginServers`, which have too little memory for it.
    test("reads a thousand tables quickly", async () => {
      const names = Array.from({ length: 1000 }, (_, index) => `many_${index}`)
      db.run(
        names
          .map((name) => `CREATE TABLE ${name} (id INT PRIMARY KEY, a INT, b TEXT, KEY (a));`)
          .join("\n"),
      )
      await connected(async (connection, catalog) => {
        await catalog.snapshot(connection)
        const started = Date.now()
        const { relations } = await catalog.refresh(connection)
        const elapsed = Date.now() - started
        const many = relations.filter(
          ({ schema, name }) => schema === db.name && name.startsWith("many_"),
        )
        same(many.length, 1000)
        assert.ok(elapsed < timeLimit(2000), `${elapsed} ms`)
      })
      db.run(`DROP TABLE ${names.join(", ")}`)
    })

    test("has the indexes, the checks and the triggers", async () => {
      await connected(async (connection, catalog) => {
        const names = ["customers", "order_items", "orders", "products"]
        const foundIndexes: string[] = []
        const foundChecks: string[] = []
        const foundNames: string[] = []
        const foundTriggers: string[] = []
        for (const name of names) {
          const detail = await catalog.detail(connection, { schema: db.name, name })
          for (const { definition } of detail.indexes) {
            foundIndexes.push(renamed(`${name}: ${definition}`))
          }
          for (const check of detail.checks) {
            foundNames.push(`${name}: ${check.name}`)
            foundChecks.push(`${name}: ${check.definition}`)
          }
          for (const trigger of detail.triggers) {
            const [moment = ""] = /(?:BEFORE|AFTER) \w+/.exec(trigger.definition) ?? []
            foundTriggers.push(`${trigger.name} ${moment}`)
            assert.ok(trigger.enabled)
            assert.ok(trigger.definition.startsWith(`CREATE TRIGGER ${trigger.name} ${moment} ON `))
          }
        }
        same<readonly string[]>(
          foundIndexes.filter((text) => !ownIndexes.includes(text)),
          indexes,
        )
        same<readonly string[]>(
          foundIndexes.filter((text) => ownIndexes.includes(text)),
          ownIndexes,
        )
        same<readonly string[]>(foundChecks, checks)
        same<readonly string[]>(foundNames, checkNames)
        same<readonly string[]>(foundTriggers, triggers)
      })
    })

    test("is read by a connection that can only read", async () => {
      await connected(async (connection, catalog) => {
        const snapshot = await catalog.snapshot(connection)
        same(find(snapshot, "orders").columns.length, 9)
        const orders = { schema: db.name, name: "orders" }
        same((await catalog.detail(connection, orders)).triggers.length, 4)
        assert.match(await catalog.ddl(connection, orders), /^CREATE TABLE `orders` \(/)
      }, true)
    })
  })
}
