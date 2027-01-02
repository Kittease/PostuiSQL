// Reads the catalog of the development server. `test/connection-native.int.test.ts` compiles this
// file and runs it again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import { connectionsTo, errorOf, pgErrorOf, same } from "../../../test/helpers/connection.ts"
import { createTestDatabase } from "../../../test/helpers/db.ts"
import { timeLimit } from "../../../test/helpers/speed.ts"
import type { CatalogSnapshot, Column, ForeignKey, Relation } from "../../core/catalog.ts"
import type {
  Connection,
  ConnectionTarget,
  Portal,
  PortalOptions,
  RequestOptions,
  ServerInfo,
  Transaction,
  TransactionOptions,
  TransactionState,
} from "../../core/connection.ts"
import { ConnectionError, RefusedError } from "../../core/errors.ts"
import type { ResultSet, Value } from "../../core/result.ts"
import type { TypeDefinition } from "../../core/type-definition.ts"
import { withoutSystemSchemas } from "../../db/catalog.ts"
import { createCatalogService } from "./catalog.ts"
import { postgresqlDialect } from "./dialect.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)

// What the seed does not have. It stays in its own schema, which the tests of the seed ignore.
db.psql(`
  CREATE SCHEMA extras;
  SET search_path = extras;

  CREATE TYPE mood AS ENUM ('so, so', 'say "hi"', 'été');
  ALTER TYPE mood ADD VALUE 'first' BEFORE 'so, so';
  CREATE TYPE nothing AS ENUM ();
  CREATE DOMAIN required AS text NOT NULL;

  CREATE TABLE reversed (
    a integer, dropped integer, b integer, c integer DEFAULT 1 + 1, d required, "e, ""f""" text,
    CONSTRAINT reversed_key PRIMARY KEY (b, a),
    CONSTRAINT reversed_unique UNIQUE (c, a) INCLUDE (d),
    CONSTRAINT positive CHECK (a > 0)
  );
  ALTER TABLE reversed DROP COLUMN dropped;
  CREATE INDEX reversed_hash ON reversed USING hash (a) WHERE a > 1;
  CREATE INDEX reversed_orders ON reversed
    (a DESC, b DESC NULLS LAST, c NULLS FIRST, "e, ""f""", (a + b), lower(d) DESC) INCLUDE (d);

  CREATE TABLE targets (id integer PRIMARY KEY, parent integer REFERENCES targets);
  CREATE TABLE actions (
    a integer REFERENCES targets ON UPDATE CASCADE ON DELETE SET NULL,
    b integer REFERENCES targets ON UPDATE RESTRICT ON DELETE SET DEFAULT,
    x integer, y integer, FOREIGN KEY (y, x) REFERENCES reversed (b, a)
  );

  CREATE TABLE visits (id integer, day date, PRIMARY KEY (id, day)) PARTITION BY RANGE (day);
  CREATE TABLE visits_old PARTITION OF visits FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');
  CREATE TABLE visits_new PARTITION OF visits FOR VALUES FROM ('2026-01-01') TO ('2027-01-01')
    PARTITION BY RANGE (day);
  CREATE TABLE visits_new_1 PARTITION OF visits_new
    FOR VALUES FROM ('2026-01-01') TO ('2026-07-01');
  INSERT INTO visits VALUES (1, '2025-03-01'), (2, '2025-04-01'), (3, '2026-03-01');
  ANALYZE visits_old, visits_new_1;
  CREATE TABLE pages (visit integer, day date, FOREIGN KEY (visit, day) REFERENCES visits)
    PARTITION BY RANGE (day);
  CREATE TABLE pages_old PARTITION OF pages FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');

  CREATE FUNCTION keep() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
  CREATE TRIGGER visits_keep AFTER INSERT ON visits FOR EACH ROW EXECUTE FUNCTION keep();
  CREATE TRIGGER reversed_keep BEFORE UPDATE ON reversed FOR EACH ROW EXECUTE FUNCTION keep();
  ALTER TABLE reversed DISABLE TRIGGER reversed_keep;

  CREATE FOREIGN DATA WRAPPER nowhere;
  CREATE SERVER nowhere FOREIGN DATA WRAPPER nowhere;
  CREATE FOREIGN TABLE remote (id integer) SERVER nowhere;`)

/** Passes the calls to a real connection, after counting them and letting a test make one fail. */
class WatchedConnection implements Connection {
  readonly #inner: Connection
  requests = 0
  failure: Error | null = null

  constructor(inner: Connection) {
    this.#inner = inner
  }

  get target(): ConnectionTarget {
    return this.#inner.target
  }
  get server(): ServerInfo {
    return this.#inner.server
  }
  get sessionId(): number | null {
    return this.#inner.sessionId
  }
  get warnings(): readonly string[] {
    return this.#inner.warnings
  }
  get types(): readonly TypeDefinition[] {
    return this.#inner.types
  }
  get transactionState(): TransactionState {
    return this.#inner.transactionState
  }
  get closed(): boolean {
    return this.#inner.closed
  }

  async query(sql: string, options?: RequestOptions): Promise<readonly ResultSet[]> {
    this.#count()
    return this.#inner.query(sql, options)
  }

  async execute(
    sql: string,
    params: readonly Value[],
    options?: RequestOptions,
  ): Promise<ResultSet> {
    this.#count()
    return this.#inner.execute(sql, params, options)
  }

  async openPortal(
    sql: string,
    params: readonly Value[],
    options?: PortalOptions,
  ): Promise<Portal> {
    this.#count()
    return this.#inner.openPortal(sql, params, options)
  }

  async transaction<T>(
    run: (transaction: Transaction) => Promise<T>,
    options?: TransactionOptions,
  ): Promise<T> {
    this.#count()
    return this.#inner.transaction(run, options)
  }

  async cancel(): Promise<void> {
    await this.#inner.cancel()
  }

  async close(): Promise<void> {
    await this.#inner.close()
  }

  #count(): void {
    this.requests++
    const failure = this.failure
    this.failure = null
    if (failure !== null) {
      throw failure
    }
  }
}

/** Runs something on a connection of its own to the test database. */
function connected(use: (connection: WatchedConnection) => Promise<void>): Promise<void> {
  return withConnection(targetWith(), (connection) => use(new WatchedConnection(connection)))
}

/** Reads the catalog on a new connection. */
async function readCatalog(target: ConnectionTarget = targetWith()): Promise<CatalogSnapshot> {
  let snapshot: CatalogSnapshot | null = null
  await withConnection(target, async (connection) => {
    snapshot = await createCatalogService().snapshot(connection)
  })
  assert.ok(snapshot !== null)
  return snapshot
}

function find(snapshot: CatalogSnapshot, schema: string, name: string): Relation {
  const found = snapshot.relations.find(
    (relation) => relation.schema === schema && relation.name === name,
  )
  assert.ok(found, `${schema}.${name} is not in the snapshot`)
  return found
}

/** Writes a column on one line: number, name, type, then what is special about it. */
function describeColumn(column: Column): string {
  const parts = [String(column.number), column.name, column.typeName]
  if (!column.nullable) parts.push("not null")
  if (column.identity !== null) parts.push(`identity ${column.identity}`)
  if (column.generated) parts.push("generated")
  if (column.defaultValue !== null) parts.push(`default ${column.defaultValue}`)
  return parts.join(" ")
}

/** Writes the kind and the keys of a relation, one per line. */
function describeKeys({ kind, primaryKey, uniqueKeys }: Relation): string[] {
  return [
    kind,
    ...(primaryKey === null ? [] : [`pk ${primaryKey.name} (${primaryKey.columns.join(", ")})`]),
    ...uniqueKeys.map((key) => `unique ${key.name} (${key.columns.join(", ")})`),
  ]
}

function describeForeignKey(key: ForeignKey): string {
  const from = `${key.from.schema}.${key.from.name} (${key.columns.join(", ")})`
  const to = `${key.to.schema}.${key.to.name} (${key.referencedColumns.join(", ")})`
  return `${key.name}: ${from} > ${to} update ${key.onUpdate} delete ${key.onDelete}`
}

interface SeedRelation {
  readonly name: string
  readonly rows: number | null
  readonly keys: readonly string[]
  readonly columns: readonly string[]
}

/** Every relation of `seed/*.sql`, sorted as in the snapshot. */
const seed: readonly SeedRelation[] = [
  {
    name: "audit.events",
    rows: 1_000_000,
    keys: ["table", "pk events_pkey (id)"],
    columns: [
      "1 id bigint not null identity always",
      "2 happened_at timestamp with time zone not null default now()",
      "3 actor text",
      "4 action text not null",
      "5 entity_id bigint not null",
      "6 payload jsonb",
    ],
  },
  {
    name: "public.Odd Names",
    rows: 2,
    keys: ["table", "pk Odd Names_pkey (Id)"],
    columns: [
      "1 Id integer not null",
      "2 order text",
      "3 with space text",
      '4 with "quotes" text',
      "5 été text",
    ],
  },
  {
    name: "public.customers",
    rows: 2000,
    keys: [
      "table",
      "pk customers_pkey (id)",
      "unique customers_email_key (email)",
      "unique customers_external_id_key (external_id)",
    ],
    columns: [
      "1 id bigint not null identity by-default",
      "2 external_id uuid not null",
      "3 email email_address not null",
      "4 name text not null",
      "5 country character(2) not null",
      "6 vip boolean not null default false",
      "7 tags text[] not null default '{}'::text[]",
      "8 preferences jsonb",
      "9 birth_date date",
      "10 created_at timestamp with time zone not null default now()",
      "11 updated_at timestamp with time zone not null default now()",
    ],
  },
  {
    name: "public.mv_product_sales",
    rows: 40,
    // Its unique index is not a constraint.
    keys: ["materialized-view"],
    columns: ["1 product_id integer", "2 name text", "3 units bigint", "4 revenue numeric"],
  },
  {
    name: "public.newsletter_signups",
    rows: 100,
    keys: ["table"],
    columns: ["1 email email_address", "2 source text", "3 signed_up_at timestamp with time zone"],
  },
  {
    name: "public.order_items",
    rows: 50_000,
    keys: ["table", "pk order_items_pkey (id)"],
    columns: [
      "1 id bigint not null identity by-default",
      "2 order_id bigint not null",
      "3 product_id integer not null",
      "4 quantity integer not null",
      "5 unit_price numeric(10,2) not null",
      "6 line_total numeric(12,2) generated",
    ],
  },
  {
    name: "public.order_line_returns",
    rows: 200,
    keys: ["table", "pk order_line_returns_pkey (id)"],
    columns: [
      "1 id bigint not null identity by-default",
      "2 order_id bigint not null",
      "3 line_number integer not null",
      "4 reason text",
      "5 returned_at timestamp with time zone not null",
    ],
  },
  {
    name: "public.order_lines",
    rows: 5000,
    keys: ["table", "pk order_lines_pkey (order_id, line_number)"],
    columns: [
      "1 order_id bigint not null",
      "2 line_number integer not null",
      "3 product_id integer not null",
      "4 quantity integer not null",
      "5 unit_price numeric(10,2) not null",
    ],
  },
  {
    name: "public.orders",
    rows: 20_000,
    keys: ["table", "pk orders_pkey (id)"],
    columns: [
      "1 id bigint not null identity by-default",
      "2 customer_id bigint not null",
      "3 status order_status not null default 'pending'::order_status",
      "4 total numeric(10,2) not null",
      "5 currency character(3) not null default 'EUR'::bpchar",
      "6 details jsonb not null default '{}'::jsonb",
      "7 shipped_at timestamp with time zone",
      "8 created_at timestamp with time zone not null default now()",
      "9 updated_at timestamp with time zone not null default now()",
    ],
  },
  {
    name: "public.products",
    rows: 40,
    keys: ["table", "pk products_pkey (id)", "unique products_sku_key (sku)"],
    columns: [
      "1 id integer not null identity by-default",
      "2 sku text not null",
      "3 name text not null",
      "4 category product_category not null",
      "5 price numeric(10,2) not null",
      "6 price_with_tax numeric(10,2) generated",
      "7 stock integer not null default 0",
      "8 handling_time interval not null default '1 day'::interval",
      "9 thumbnail bytea",
      "10 description text",
    ],
  },
  {
    name: "public.type_samples",
    rows: 5,
    keys: ["table", "pk type_samples_pkey (id)"],
    columns: [
      "1 id integer not null",
      "2 label text not null",
      "3 a_smallint smallint",
      "4 a_bigint bigint",
      "5 a_real real",
      "6 a_double double precision",
      "7 a_numeric numeric",
      "8 a_boolean boolean",
      "9 a_text text",
      "10 a_varchar character varying(20)",
      "11 a_bytea bytea",
      "12 a_date date",
      "13 a_time time without time zone",
      "14 a_timestamp timestamp without time zone",
      "15 a_timestamptz timestamp with time zone",
      "16 an_interval interval",
      "17 a_uuid uuid",
      "18 a_json json",
      "19 a_jsonb jsonb",
      "20 an_inet inet",
      "21 an_int_range int4range",
      "22 an_enum order_status",
      "23 a_domain email_address",
      "24 some_integers integer[]",
      "25 some_texts text[]",
      "26 some_enums order_status[]",
    ],
  },
  {
    name: "public.v_monthly_revenue",
    rows: null,
    keys: ["view"],
    columns: ["1 month text", "2 orders bigint", "3 revenue numeric"],
  },
]

/** Every foreign key of `seed/*.sql`. */
const seedForeignKeys: readonly string[] = [
  "order_items_order_id_fkey: public.order_items (order_id) > public.orders (id) update no-action delete cascade",
  "order_items_product_id_fkey: public.order_items (product_id) > public.products (id) update no-action delete no-action",
  "order_line_returns_order_id_line_number_fkey: public.order_line_returns (order_id, line_number) > public.order_lines (order_id, line_number) update no-action delete no-action",
  "order_lines_order_id_fkey: public.order_lines (order_id) > public.orders (id) update no-action delete cascade",
  "order_lines_product_id_fkey: public.order_lines (product_id) > public.products (id) update no-action delete no-action",
  "orders_customer_id_fkey: public.orders (customer_id) > public.customers (id) update no-action delete no-action",
]

/** Checks a snapshot against everything the seed creates. */
function checkSeed(snapshot: CatalogSnapshot): void {
  const ofSeed = (schema: string) => schema === "public" || schema === "audit"
  same(snapshot.database, db.name)
  same(snapshot.searchPath, ["pg_catalog", "public"])

  const relations = withoutSystemSchemas(snapshot).relations.filter(({ schema }) => ofSeed(schema))
  same(
    relations.map(({ schema, name }) => `${schema}.${name}`),
    seed.map(({ name }) => name),
  )
  for (const [index, expected] of seed.entries()) {
    const relation = relations[index]
    assert.ok(relation)
    same(describeKeys(relation), [...expected.keys])
    same(relation.columns.map(describeColumn), [...expected.columns])
    const { estimatedRows } = relation
    if (expected.rows === null) {
      assert.equal(estimatedRows, null)
    } else {
      // Autovacuum may have counted again from a sample.
      const error = Math.abs((estimatedRows ?? 0) - expected.rows)
      assert.ok(error <= expected.rows * 0.05, `${expected.name}: ${estimatedRows} rows`)
    }
  }

  same(snapshot.foreignKeys.filter(({ from }) => ofSeed(from.schema)).map(describeForeignKey), [
    ...seedForeignKeys,
  ])
  same(
    snapshot.enums
      .filter(({ schema }) => ofSeed(schema))
      .map(({ schema, name, labels }) => `${schema}.${name}: ${labels.join(", ")}`),
    [
      "public.order_status: pending, paid, shipped, refunded, cancelled",
      "public.product_category: input, audio, cables, desk",
    ],
  )
}

test("the snapshot has every relation, key, foreign key and enum of the seed", async () => {
  checkSeed(await readCatalog())
})

test("the readonly role reads the same catalog", async () => {
  await withConnection(targetWith({ user: "readonly", readOnly: true }), async (connection) => {
    const catalog = createCatalogService()
    checkSeed(await catalog.snapshot(connection))
    const detail = await catalog.detail(connection, { schema: "public", name: "orders" })
    assert.equal(detail.indexes.length, 4)
    assert.equal(detail.triggers.length, 2)
    assert.ok((await catalog.databases(connection)).includes(db.name))
  })
})

test("OIDs and column numbers are those the server gives with a result", async () => {
  await connected(async (connection) => {
    const orders = find(await createCatalogService().snapshot(connection), "public", "orders")
    const { fields } = await connection.execute("SELECT * FROM public.orders LIMIT 0", [])
    same(
      fields.map((field) => [field.tableOid, field.columnNumber, field.typeOid]),
      orders.columns.map((column) => [orders.oid, column.number, column.typeOid]),
    )
  })
})

test("system schemas are marked, and hidden on request", async () => {
  const snapshot = await readCatalog()
  same(
    snapshot.schemas.map(({ name, system }) => `${name}${system ? " system" : ""}`),
    ["audit", "extras", "public", "information_schema system", "pg_catalog system"],
  )
  same(describeKeys(find(snapshot, "pg_catalog", "pg_class")).slice(0, 2), [
    "table",
    "pk pg_class_oid_index (oid)",
  ])
  assert.equal(find(snapshot, "information_schema", "tables").kind, "view")

  const visible = withoutSystemSchemas(snapshot)
  same(
    visible.schemas.map(({ name }) => name),
    ["audit", "extras", "public"],
  )
  assert.ok(visible.relations.every(({ schema }) => !/^pg_|^information_schema$/.test(schema)))
})

test("the dialect tells the schemas of the system as the server does", async () => {
  await connected(async (connection) => {
    await connection.execute("CREATE TEMP TABLE mine (id integer)", [])
    const { schemas } = await createCatalogService().snapshot(connection)
    // The temporary schema of the session is of the user, whatever its name says.
    assert.ok(schemas.some(({ name, system }) => name.startsWith("pg_temp_") && !system))
    same(
      schemas.map(({ name }) => `${name} ${postgresqlDialect.isSystemSchema(name)}`),
      schemas.map(({ name, system }) => `${name} ${system}`),
    )
  })
})

test("a key lists its columns in its own order, without those it only includes", async () => {
  const reversed = find(await readCatalog(), "extras", "reversed")
  same(describeKeys(reversed), ["table", "pk reversed_key (b, a)", "unique reversed_unique (c, a)"])
  // The dropped column leaves a hole, and the domain refuses NULL.
  same(reversed.columns.map(describeColumn), [
    "1 a integer not null",
    "3 b integer not null",
    "4 c integer default (1 + 1)",
    "5 d extras.required not null",
    '6 e, "f" text',
  ])
  assert.equal(reversed.estimatedRows, null, "nothing has counted its rows")
})

test("foreign keys tell their actions, and are listed once for partitioned tables", async () => {
  const { foreignKeys } = await readCatalog()
  same(foreignKeys.filter(({ from }) => from.schema === "extras").map(describeForeignKey), [
    "actions_a_fkey: extras.actions (a) > extras.targets (id) update cascade delete set-null",
    "actions_b_fkey: extras.actions (b) > extras.targets (id) update restrict delete set-default",
    "actions_y_x_fkey: extras.actions (y, x) > extras.reversed (b, a) update no-action delete no-action",
    "pages_visit_day_fkey: extras.pages (visit, day) > extras.visits (id, day) update no-action delete no-action",
    "pages_visit_day_fkey: extras.pages_old (visit, day) > extras.visits (id, day) update no-action delete no-action",
    "targets_parent_fkey: extras.targets (parent) > extras.targets (id) update no-action delete no-action",
  ])
})

test("a partitioned table counts the rows of its partitions", async () => {
  const snapshot = await readCatalog()
  const describe = (name: string) => {
    const { kind, estimatedRows } = find(snapshot, "extras", name)
    return `${kind} ${estimatedRows}`
  }
  same(["visits", "visits_old", "visits_new", "visits_new_1", "pages", "remote"].map(describe), [
    "partitioned-table 3",
    "table 2",
    "partitioned-table 1",
    "table 1",
    "partitioned-table null",
    "foreign-table null",
  ])
})

test("enum labels keep their order and their punctuation", async () => {
  const { enums } = await readCatalog()
  const labels = (name: string) => {
    const found = enums.find((type) => type.schema === "extras" && type.name === name)
    return found === undefined ? null : [...found.labels]
  }
  same(labels("mood"), ["first", "so, so", 'say "hi"', "été"])
  same(labels("nothing"), [])
})

test("the detail has the indexes, checks and triggers of a relation", async () => {
  await connected(async (connection) => {
    const catalog = createCatalogService()
    same(await catalog.detail(connection, { schema: "extras", name: "reversed" }), {
      indexes: [
        {
          name: "reversed_key",
          unique: true,
          primary: true,
          method: "btree",
          keys: ["b", "a"],
          definition: "CREATE UNIQUE INDEX reversed_key ON extras.reversed USING btree (b, a)",
        },
        {
          name: "reversed_hash",
          unique: false,
          primary: false,
          method: "hash",
          keys: ["a"],
          definition: "CREATE INDEX reversed_hash ON extras.reversed USING hash (a) WHERE (a > 1)",
        },
        {
          name: "reversed_orders",
          unique: false,
          primary: false,
          method: "btree",
          keys: [
            "a DESC",
            "b DESC NULLS LAST",
            "c NULLS FIRST",
            '"e, ""f"""',
            "(a + b)",
            "lower(d::text) DESC",
          ],
          definition:
            'CREATE INDEX reversed_orders ON extras.reversed USING btree (a DESC, b DESC NULLS LAST, c NULLS FIRST, "e, ""f""", ((a + b)), lower((d)::text) DESC) INCLUDE (d)',
        },
        {
          name: "reversed_unique",
          unique: true,
          primary: false,
          method: "btree",
          keys: ["c", "a"],
          definition:
            "CREATE UNIQUE INDEX reversed_unique ON extras.reversed USING btree (c, a) INCLUDE (d)",
        },
      ],
      checks: [{ name: "positive", definition: "CHECK (a > 0)" }],
      triggers: [
        {
          name: "reversed_keep",
          enabled: false,
          definition:
            "CREATE TRIGGER reversed_keep BEFORE UPDATE ON extras.reversed FOR EACH ROW EXECUTE FUNCTION extras.keep()",
        },
      ],
    })

    // The triggers of its foreign key are internal, but not the one it gets from its table.
    const partition = await catalog.detail(connection, { schema: "extras", name: "visits_old" })
    same(
      partition.triggers.map(({ name, enabled }) => `${name} ${enabled}`),
      ["visits_keep true"],
    )
    const view = await catalog.detail(connection, { schema: "public", name: "v_monthly_revenue" })
    same(view, { indexes: [], checks: [], triggers: [] })
    const odd = await catalog.detail(connection, { schema: "public", name: "Odd Names" })
    same(
      odd.indexes.map(({ name, keys }) => `${name}: ${keys.join()}`),
      ['Odd Names_pkey: "Id"'],
    )
  })
})

test("policies are those of pg_policies, with whether they are applied", async () => {
  const [first, second] = [db.createRole(), db.createRole()]
  db.psql(`
    SET search_path = extras;
    CREATE TABLE teams (id integer PRIMARY KEY, member name);
    CREATE TABLE notes (id integer PRIMARY KEY, team integer, day date, draft boolean);
    ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
    ALTER TABLE notes FORCE ROW LEVEL SECURITY;
    CREATE POLICY "Own team" ON notes
      USING (EXISTS (SELECT FROM teams WHERE teams.id = team AND member = current_user))
      WITH CHECK (team > 0 AND NOT draft);
    CREATE POLICY recent ON notes AS RESTRICTIVE FOR SELECT TO ${second}, ${first}
      USING (day > '2026-01-01' OR draft);
    CREATE TABLE closed (id integer);
    ALTER TABLE closed ENABLE ROW LEVEL SECURITY;
    CREATE TABLE idle (id integer);
    CREATE POLICY adding ON idle FOR INSERT WITH CHECK (id > 0);
    CREATE POLICY changing ON idle FOR UPDATE USING (true);
    CREATE POLICY deleting ON idle FOR DELETE USING (id = 1);`)
  await connected(async (connection) => {
    const snapshot = await createCatalogService().snapshot(connection)
    assert.equal(connection.requests, 1)
    const { enabled, forced, policies } = find(snapshot, "extras", "notes").rowSecurity
    same([enabled, forced], [true, true])
    same(
      policies.map(({ name, permissive, roles, command }) =>
        [name, permissive ? "PERMISSIVE" : "RESTRICTIVE", roles.join(), command].join(" "),
      ),
      ["Own team PERMISSIVE public ALL", `recent RESTRICTIVE ${first},${second} SELECT`],
    )
    const { rows } = await connection.execute(
      `SELECT tablename, policyname, permissive, array_to_string(roles, ','), cmd, qual, with_check
       FROM pg_policies WHERE schemaname = 'extras' ORDER BY tablename, policyname`,
      [],
    )
    const read: (string | null)[][] = []
    for (const table of ["idle", "notes"]) {
      for (const policy of find(snapshot, "extras", table).rowSecurity.policies) {
        const kind = policy.permissive ? "PERMISSIVE" : "RESTRICTIVE"
        const { name, roles, command, using, check } = policy
        read.push([table, name, kind, roles.join(","), command, using, check])
      }
    }
    assert.equal(read.length, 5)
    same(
      read,
      rows.map((row) => [...row]),
    )

    const closed = find(snapshot, "extras", "closed").rowSecurity
    same([closed.enabled, closed.forced, closed.policies.length], [true, false, 0])
    const idle = find(snapshot, "extras", "idle").rowSecurity
    same([idle.enabled, idle.forced], [false, false])
    const orders = find(snapshot, "public", "orders").rowSecurity
    same([orders.enabled, orders.forced, orders.policies.length], [false, false, 0])
  })
  db.psql("DROP TABLE extras.notes, extras.teams, extras.closed, extras.idle")
})

test("a thousand tables with policies do not slow the snapshot down", async () => {
  db.psql(`
    CREATE SCHEMA many;
    DO $$ BEGIN FOR i IN 1..1000 LOOP
      EXECUTE format('CREATE TABLE many.t%s (id integer PRIMARY KEY, owner text, at date)', i);
      EXECUTE format('ALTER TABLE many.t%s ENABLE ROW LEVEL SECURITY', i);
      EXECUTE format('CREATE POLICY own ON many.t%s USING (owner = current_user)', i);
      EXECUTE format('CREATE POLICY recent ON many.t%s AS RESTRICTIVE USING (at > now())', i);
    END LOOP; END $$;`)
  await connected(async (connection) => {
    const start = performance.now()
    const { relations } = await createCatalogService().snapshot(connection)
    const elapsed = performance.now() - start
    const secured = relations.filter(({ schema }) => schema === "many")
    assert.equal(secured.length, 1000)
    assert.ok(secured.every(({ rowSecurity }) => rowSecurity.policies.length === 2))
    // The first one takes about 50 ms on a calm machine, against 20 ms without the policies.
    assert.ok(elapsed < timeLimit(500), `${Math.round(elapsed)} ms`)
  })
  db.psql("DROP SCHEMA many CASCADE")
})

test("the detail of a relation that does not exist says so", async () => {
  await connected(async (connection) => {
    const missing = { schema: "extras", name: "later" }
    const catalog = createCatalogService()
    const error = await pgErrorOf(catalog.detail(connection, missing))
    assert.equal(error.code, "42P01")
    assert.equal(error.message, 'relation "extras.later" does not exist')

    // The failure is not kept.
    await connection.query("CREATE TABLE extras.later (id integer PRIMARY KEY)")
    assert.equal((await catalog.detail(connection, missing)).indexes.length, 1)
    await connection.query("DROP TABLE extras.later")
  })
})

test("a snapshot is one request, whatever the number of tables", async () => {
  await connected(async (connection) => {
    const catalog = createCatalogService()
    await catalog.snapshot(connection)
    assert.equal(connection.requests, 1)

    await connection.query("CREATE SCHEMA many")
    const tables = Array.from({ length: 50 }, (_, index) => `CREATE TABLE many.t${index} (id int)`)
    await connection.query(tables.join(";"))
    connection.requests = 0
    const { relations } = await catalog.refresh(connection)
    assert.equal(connection.requests, 1)
    assert.equal(relations.filter(({ schema }) => schema === "many").length, 50)
    await connection.query("DROP SCHEMA many CASCADE")
  })
})

test("refresh sees a table created after the first load, and snapshot then keeps it", async () => {
  await connected(async (connection) => {
    const catalog = createCatalogService()
    const names = (snapshot: CatalogSnapshot) =>
      snapshot.relations.filter(({ schema }) => schema === "extras").map(({ name }) => name)
    const before = names(await catalog.snapshot(connection))
    assert.ok(!before.includes("fresh"))

    // Another session, as when the user works in another program.
    db.psql("CREATE TABLE extras.fresh (id integer)")
    same(names(await catalog.snapshot(connection)), before)
    assert.equal(connection.requests, 1)
    const after = names(await catalog.refresh(connection))
    same(
      after.filter((name) => !before.includes(name)),
      ["fresh"],
    )
    same(names(await catalog.snapshot(connection)), after)
    assert.equal(connection.requests, 2)
    db.psql("DROP TABLE extras.fresh")
  })
})

test("a detail is read once, until refresh", async () => {
  await connected(async (connection) => {
    const catalog = createCatalogService()
    const indexes = async (name: string) =>
      (await catalog.detail(connection, { schema: "extras", name })).indexes.length
    same(await Promise.all([indexes("remote"), indexes("remote"), indexes("targets")]), [0, 0, 1])
    assert.equal(connection.requests, 2)

    db.psql("CREATE INDEX targets_parent ON extras.targets (parent)")
    assert.equal(await indexes("targets"), 1)
    assert.equal(connection.requests, 2)

    // Both share a request sent before the refresh, so its answer is not kept.
    const [, , early] = await Promise.all([
      indexes("actions"),
      catalog.refresh(connection),
      indexes("actions"),
    ])
    assert.equal(early, 0)
    assert.equal(connection.requests, 4)
    assert.equal(await indexes("actions"), 0)
    assert.equal(await indexes("targets"), 2)
    assert.equal(connection.requests, 6)
    db.psql("DROP INDEX extras.targets_parent")
  })
})

test("calls made during the first load share it, and refresh reads again", async () => {
  await connected(async (connection) => {
    const catalog = createCatalogService()
    await Promise.all([catalog.snapshot(connection), catalog.snapshot(connection)])
    assert.equal(connection.requests, 1)
    await Promise.all([catalog.refresh(connection), catalog.refresh(connection)])
    assert.equal(connection.requests, 3)
  })
})

test("a failed load is tried again, and a failed refresh keeps the snapshot", async () => {
  await connected(async (connection) => {
    const catalog = createCatalogService()
    connection.failure = new RefusedError("Not now.")
    assert.match(String(await errorOf(catalog.snapshot(connection))), /Not now/)
    await catalog.snapshot(connection)
    assert.equal(connection.requests, 2)

    connection.failure = new RefusedError("Not now.")
    assert.match(String(await errorOf(catalog.refresh(connection))), /Not now/)
    await catalog.snapshot(connection)
    assert.equal(connection.requests, 3)
  })
})

test("each connection has its own catalog, gone when it closes", async () => {
  const catalog = createCatalogService()
  await connected(async (connection) => {
    await catalog.snapshot(connection)
    await withConnection(targetWith({ database: "postgres" }), async (other) => {
      assert.equal((await catalog.snapshot(other)).database, "postgres")
    })
    assert.equal((await catalog.snapshot(connection)).database, db.name)

    await connection.close()
    for (const call of [catalog.snapshot(connection), catalog.databases(connection)]) {
      const error = await errorOf(call)
      assert.ok(error instanceof ConnectionError, String(error))
      assert.equal(error.problem, "closed")
    }
  })
})

test("temporary tables are those of the session", async () => {
  await connected(async (connection) => {
    await connection.query("CREATE TEMPORARY TABLE mine (id integer)")
    await connected(async (other) => {
      await other.query("CREATE TEMPORARY TABLE theirs (id integer)")
      const snapshot = withoutSystemSchemas(await createCatalogService().snapshot(connection))
      const names = snapshot.relations.map(({ name }) => name)
      assert.ok(names.includes("mine"))
      assert.ok(!names.includes("theirs"))
      const temporary = snapshot.relations.find(({ name }) => name === "mine")?.schema
      assert.equal(snapshot.searchPath[0], temporary)
    })
  })
})

test("lists the databases that accept connections", async () => {
  await connected(async (connection) => {
    const names = await createCatalogService().databases(connection)
    assert.ok(names.includes(db.name))
    assert.ok(names.includes("postgres"))
    assert.ok(!names.includes("template0"))
    same([...names], [...names].sort())
  })
})
