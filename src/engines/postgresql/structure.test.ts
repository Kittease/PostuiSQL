// The SQL that PostgreSQL writes for each change of a table, and what it says before it runs.
// `structure.int.test.ts` runs these changes on a real server.
import assert from "node:assert/strict"
import { beforeEach, describe, test } from "node:test"
import { createShopDatabase, FakeConnection } from "../../core/fakes/index.ts"
import {
  type ColumnEdits,
  type ConnectionTarget,
  cancelledError,
  isCancelled,
  type NewColumn,
  type NewConstraint,
  type NewIndex,
  PgError,
  RefusedError,
  type RelationRef,
  type ResultSet,
  type Row,
  type StructureChange,
  type StructurePlan,
  type TableParts,
  type Value,
} from "../../core/index.ts"
import { postgresqlStructure } from "./structure.ts"

const target: ConnectionTarget = {
  host: "localhost",
  port: 5432,
  database: "shop",
  user: "ada",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
}

/** A server that only knows what the plans ask. */
class AskedConnection extends FakeConnection {
  /** The names that are taken in the schema. */
  taken: readonly string[] = []
  /** What goes with a column: its kind and its name. */
  parts: readonly Row[] = []
  partitions = 0
  /** The old type, its category, the new ones, and the collation to keep. */
  knownTypes: Row | PgError | null = null
  asked = 0

  override async execute(sql: string, params: readonly Value[]): Promise<ResultSet> {
    this.asked++
    const rows = this.#answer(sql, params)
    return {
      fields: [],
      rows,
      command: `SELECT ${rows.length}`,
      rowCount: rows.length,
      notices: [],
    }
  }

  #answer(sql: string, params: readonly Value[]): readonly Row[] {
    if (sql.includes("json_array_elements_text")) {
      const wanted: unknown = JSON.parse(params[1] ?? "[]")
      assert.ok(Array.isArray(wanted))
      return this.taken.filter((name) => wanted.includes(name)).map((name) => [name])
    }
    if (sql.includes("to_regtype")) {
      if (this.knownTypes instanceof PgError) {
        throw this.knownTypes
      }
      return this.knownTypes === null ? [] : [this.knownTypes]
    }
    if (sql.includes("pg_depend")) {
      return this.parts
    }
    assert.match(sql, /pg_partition_tree/)
    return [[String(this.partitions)]]
  }
}

const relation: RelationRef = { schema: "public", name: "orders" }
const customers: RelationRef = { schema: "public", name: "customers" }
const limit = "SET LOCAL lock_timeout = '5s'"

let connection: AskedConnection
let orders: TableParts

beforeEach(() => {
  const database = createShopDatabase()
  connection = new AskedConnection(database, target)
  const table = database.tables.find(({ relation: { name } }) => name === "orders")
  assert.ok(table !== undefined)
  orders = {
    relation: { ...table.relation, estimatedRows: 1_000_000 },
    detail: table.detail,
    foreignKeys: database.foreignKeys.filter(
      ({ from, to }) => from.name === "orders" || to.name === "orders",
    ),
  }
})

function planOf(
  change: StructureChange,
  table: TableParts | null = orders,
): Promise<StructurePlan> {
  return postgresqlStructure.plan(connection, change, table)
}

/** The statements that change something. The limit of the wait always comes before them. */
async function sqlOf(change: StructureChange): Promise<readonly string[]> {
  const { statements } = await planOf(change)
  const [first, ...others] = statements
  assert.deepEqual(first, { sql: limit, changes: false })
  assert.ok(others.every(({ changes }) => changes))
  return others.map(({ sql }) => sql)
}

async function refusalOf(change: StructureChange): Promise<string> {
  let message = ""
  await assert.rejects(planOf(change), (error) => {
    assert.ok(error instanceof RefusedError, String(error))
    message = error.message
    return true
  })
  return message
}

function column(name: string, type: string, changes: Partial<NewColumn> = {}): NewColumn {
  return {
    name,
    type,
    nullable: true,
    defaultValue: null,
    identity: null,
    expression: null,
    ...changes,
  }
}

const add = (added: NewColumn): StructureChange => ({
  kind: "add-column",
  relation,
  column: added,
})

const change = (name: string, to: Partial<ColumnEdits>): StructureChange => ({
  kind: "change-column",
  relation,
  column: name,
  to: { name: null, type: null, convertWith: null, nullable: null, defaultValue: null, ...to },
})

const index = (changes: Partial<NewIndex>): StructureChange => ({
  kind: "add-index",
  relation,
  index: {
    name: null,
    unique: false,
    method: null,
    keys: [{ kind: "column", text: "status", descending: false }],
    condition: null,
    ...changes,
  },
})

const constrain = (constraint: NewConstraint): StructureChange => ({
  kind: "add-constraint",
  relation,
  constraint,
})

const toCustomers: NewConstraint = {
  kind: "foreign-key",
  name: null,
  columns: ["customer_id"],
  to: customers,
  referencedColumns: ["id"],
  onUpdate: "no-action",
  onDelete: "set-null",
}

describe("a plan", () => {
  test("runs in a transaction, and gives up when it waits for too long", async () => {
    assert.deepEqual(await planOf(add(column("note", "text"))), {
      before: [],
      statements: [
        { sql: limit, changes: false },
        { sql: "ALTER TABLE public.orders\n  ADD COLUMN note text", changes: true },
      ],
      check: null,
      after: [],
      transaction: true,
      unchanged: null,
      losses: [],
      warnings: [],
      inUse: "public.orders is used by another session.",
    })
  })

  test("names every table that it waits for", async () => {
    const inUse = async (one: StructureChange) => (await planOf(one)).inUse
    assert.equal(
      await inUse(constrain(toCustomers)),
      "public.orders or public.customers is used by another session.",
    )
    assert.equal(
      await inUse({ kind: "drop-column", relation, column: "customer_id" }),
      "public.orders or public.customers is used by another session.",
    )
    assert.equal(
      await inUse({ kind: "drop-column", relation, column: "status" }),
      "public.orders is used by another session.",
    )
    assert.equal(
      await inUse({ kind: "create-table", relation, columns: [], constraints: [] }),
      null,
    )
  })

  test("can be cancelled while it asks the server", async () => {
    const error = cancelledError()
    connection.knownTypes = error
    await assert.rejects(planOf(change("total", { type: "int" })), isCancelled)
  })
})

describe("the SQL of a table", () => {
  test("create-table", async () => {
    const columns = [
      column("id", "bigint", { nullable: false, identity: "always" }),
      column("order_id", " bigint ", { nullable: false }),
      column("Carrier", "text", { nullable: false, defaultValue: "'post'" }),
      column("size", "int", { expression: 'length("Carrier")' }),
    ]
    const constraints: NewConstraint[] = [
      { kind: "primary-key", name: null, columns: ["id"] },
      { kind: "unique", name: "one_each", columns: ["order_id", "Carrier"] },
      { kind: "check", name: null, condition: "\"Carrier\" <> ''" },
      { ...toCustomers, columns: ["order_id"], to: relation, onDelete: "cascade" },
    ]
    const shipments = { schema: "public", name: "shipments" }
    const made: StructureChange = {
      kind: "create-table",
      relation: shipments,
      columns,
      constraints,
    }
    assert.deepEqual(await sqlOf(made), [
      `CREATE TABLE public.shipments (
  id bigint GENERATED ALWAYS AS IDENTITY,
  order_id bigint NOT NULL,
  "Carrier" text NOT NULL DEFAULT 'post',
  size int GENERATED ALWAYS AS (length("Carrier")) STORED,
  CONSTRAINT shipments_pkey PRIMARY KEY (id),
  CONSTRAINT one_each UNIQUE (order_id, "Carrier"),
  CONSTRAINT "shipments_Carrier_check" CHECK ("Carrier" <> ''),
  CONSTRAINT shipments_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders (id) ON DELETE CASCADE
)`,
    ])
    const { losses, warnings, inUse } = await planOf(made, null)
    assert.deepEqual([losses, warnings], [[], []])
    assert.equal(inUse, "public.orders is used by another session.")
  })

  test("rename-table", async () => {
    const renamed: StructureChange = { kind: "rename-table", relation, name: "Old orders" }
    assert.deepEqual(await sqlOf(renamed), ['ALTER TABLE public.orders\n  RENAME TO "Old orders"'])
    assert.deepEqual((await planOf(renamed)).warnings, [
      "Programs and functions that use the name orders have to be changed.",
    ])
  })

  test("drop-table says how many rows go, and the partitions", async () => {
    const dropped: StructureChange = { kind: "drop-table", relation }
    assert.deepEqual(await sqlOf(dropped), ["DROP TABLE public.orders"])
    assert.equal(connection.asked, 0)
    const lossesWith = async (kind: "table" | "partitioned-table", estimatedRows: number | null) =>
      (await planOf(dropped, { ...orders, relation: { ...orders.relation, kind, estimatedRows } }))
        .losses
    const withRows = (rows: string) => [`The table public.orders is dropped, with ${rows}.`]
    for (const [count, rows] of [
      [null, "all its rows"],
      [0, "all its rows"],
      [1, "about 1 row"],
      [999, "about 999 rows"],
      [12_400, "about 12.4k rows"],
      [999_600, "about 1.0M rows"],
    ] as const) {
      assert.deepEqual(await lossesWith("table", count), withRows(rows))
    }
    assert.deepEqual(await lossesWith("partitioned-table", 8), withRows("about 8 rows"))
    connection.partitions = 1
    assert.deepEqual(await lossesWith("partitioned-table", 8), [
      ...withRows("about 8 rows"),
      "Its partition goes with it.",
    ])
    connection.partitions = 12
    assert.deepEqual(await lossesWith("partitioned-table", 8), [
      ...withRows("about 8 rows"),
      "Its 12 partitions go with it.",
    ])
  })
})

describe("the SQL of a column", () => {
  test("add-column, and what others notice", async () => {
    const plan = await planOf(add(column("token", "uuid", { defaultValue: "gen_random_uuid()" })))
    assert.equal(
      plan.statements[1]?.sql,
      "ALTER TABLE public.orders\n  ADD COLUMN token uuid DEFAULT gen_random_uuid()",
    )
    assert.deepEqual(plan.warnings, [
      "Nobody can read or write public.orders while its rows are written again, if each one gets its own default.",
    ])
    const numbered = await planOf(add(column("number", "int", { identity: "by-default" })))
    assert.equal(
      numbered.statements[1]?.sql,
      "ALTER TABLE public.orders\n  ADD COLUMN number int GENERATED BY DEFAULT AS IDENTITY",
    )
    assert.deepEqual(numbered.warnings, [
      "Nobody can read or write public.orders while its rows are written again.",
    ])
    assert.deepEqual((await planOf(add(column("a", "int", { defaultValue: "1" })))).warnings, [])
  })

  test("change-column writes only what changed", async () => {
    const start = "ALTER TABLE public.orders\n  ALTER COLUMN"
    assert.deepEqual(await sqlOf(change("total", { nullable: false })), [
      `${start} total SET NOT NULL`,
    ])
    assert.deepEqual(await sqlOf(change("total", { nullable: true })), [
      `${start} total DROP NOT NULL`,
    ])
    assert.deepEqual(await sqlOf(change("total", { defaultValue: { sql: "0" } })), [
      `${start} total SET DEFAULT 0`,
    ])
    assert.deepEqual(await sqlOf(change("total", { defaultValue: { sql: null } })), [
      `${start} total DROP DEFAULT`,
    ])
    assert.equal(connection.asked, 0)
    assert.deepEqual(await sqlOf(change("total", { type: "int" })), [`${start} total TYPE int`])
    assert.deepEqual(await sqlOf(change("total", { type: "int", convertWith: "total::int" })), [
      `${start} total TYPE int USING total::int`,
    ])
    assert.equal(
      await refusalOf(change("total", {})),
      "Nothing changes in total. Change one of its fields first.",
    )
    assert.equal(
      await refusalOf(change("gone", { nullable: true })),
      "public.orders has no column gone. Read its structure again.",
    )
  })

  test("a conversion without another type keeps the one that the column has", async () => {
    assert.deepEqual(await sqlOf(change("total", { convertWith: "total * 2" })), [
      "ALTER TABLE public.orders\n  ALTER COLUMN total TYPE numeric(10,2) USING total * 2",
    ])
  })

  test("the old default goes before the type, and the new one comes after it", async () => {
    const before = orders
    const withDefault = (defaultValue: string | null): TableParts => ({
      ...before,
      relation: {
        ...before.relation,
        columns: before.relation.columns.map((one) => ({ ...one, defaultValue })),
      },
    })
    const both = change("currency", { type: "text", defaultValue: { sql: "'EUR'" } })
    orders = withDefault("'EUR'::bpchar")
    assert.deepEqual(await sqlOf(both), [
      `ALTER TABLE public.orders
  ALTER COLUMN currency DROP DEFAULT,
  ALTER COLUMN currency TYPE text,
  ALTER COLUMN currency SET DEFAULT 'EUR'`,
    ])
    assert.deepEqual(
      await sqlOf(change("currency", { type: "text", defaultValue: { sql: null } })),
      [
        `ALTER TABLE public.orders
  ALTER COLUMN currency DROP DEFAULT,
  ALTER COLUMN currency TYPE text`,
      ],
    )
    orders = withDefault(null)
    assert.deepEqual(await sqlOf(both), [
      `ALTER TABLE public.orders
  ALTER COLUMN currency TYPE text,
  ALTER COLUMN currency SET DEFAULT 'EUR'`,
    ])
  })

  test("a new name has its own statement, the last one", async () => {
    const renamed = change("status", { name: "State", nullable: true })
    assert.deepEqual(await sqlOf(renamed), [
      "ALTER TABLE public.orders\n  ALTER COLUMN status DROP NOT NULL",
      'ALTER TABLE public.orders\n  RENAME COLUMN status TO "State"',
    ])
    assert.deepEqual((await planOf(renamed)).warnings, [
      "Programs and functions that use the name status have to be changed.",
    ])
  })

  test("a column keeps its collation, unless another one is typed", async () => {
    connection.knownTypes = ["bpchar", "S", "text", "S", 'pg_catalog."C"']
    assert.deepEqual(await sqlOf(change("currency", { type: "text" })), [
      'ALTER TABLE public.orders\n  ALTER COLUMN currency TYPE text COLLATE pg_catalog."C"',
    ])
    connection.knownTypes = new PgError({
      severity: "ERROR",
      code: "42601",
      message: "syntax error",
    })
    assert.deepEqual(await sqlOf(change("currency", { type: 'text COLLATE "fr"' })), [
      'ALTER TABLE public.orders\n  ALTER COLUMN currency TYPE text COLLATE "fr"',
    ])
  })

  test("drop-column names what goes with it", async () => {
    connection.parts = [
      ["check", "orders_note_check"],
      ["index", "orders_note_idx"],
    ]
    const dropped: StructureChange = { kind: "drop-column", relation, column: "details" }
    assert.deepEqual(await sqlOf(dropped), ["ALTER TABLE public.orders\n  DROP COLUMN details"])
    assert.deepEqual((await planOf(dropped)).losses, [
      "The column details is dropped, with its value in about 1.0M rows.",
      "The check orders_note_check goes with it.",
      "The index orders_note_idx goes with it.",
    ])
  })
})

describe("the SQL of an index", () => {
  test("add-index", async () => {
    assert.deepEqual(await sqlOf(index({})), [
      "CREATE INDEX orders_status_idx\n  ON public.orders (status)",
    ])
    const keys: NewIndex["keys"] = [
      { kind: "expression", text: "lower(currency) || 'a'", descending: false },
      { kind: "column", text: "Odd", descending: true },
    ]
    const full = index({ unique: true, method: "btree", keys, condition: "total > 0" })
    assert.deepEqual(await sqlOf(full), [
      `CREATE UNIQUE INDEX "orders_lower_Odd_idx"
  ON public.orders USING btree ((lower(currency) || 'a'), "Odd" DESC)
  WHERE total > 0`,
    ])
    assert.deepEqual((await planOf(full)).warnings, [
      "Nobody can write in public.orders until the index is built.",
    ])
  })

  test("drop-index", async () => {
    const dropped: StructureChange = { kind: "drop-index", relation, name: "Odd idx" }
    assert.deepEqual(await sqlOf(dropped), ['DROP INDEX public."Odd idx"'])
    assert.deepEqual((await planOf(dropped)).losses, ["The index Odd idx is dropped."])
  })
})

describe("the SQL of a constraint", () => {
  test("add-constraint", async () => {
    const cases: readonly (readonly [NewConstraint, string, string])[] = [
      [
        { kind: "primary-key", name: null, columns: ["id", "status"] },
        "orders_pkey PRIMARY KEY (id, status)",
        "Nobody can read or write public.orders until its index is built.",
      ],
      [
        { kind: "unique", name: "Mine", columns: ["id"] },
        '"Mine" UNIQUE (id)',
        "Nobody can read or write public.orders until its index is built.",
      ],
      [
        { kind: "check", name: null, condition: "total >= 0" },
        "orders_total_check CHECK (total >= 0)",
        "Nobody can read or write public.orders while its rows are checked.",
      ],
      [
        { ...toCustomers, onUpdate: "set-default" },
        "orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers (id) ON UPDATE SET DEFAULT ON DELETE SET NULL",
        "Nobody can write in public.orders or public.customers while the rows are checked.",
      ],
    ]
    for (const [constraint, sql, warning] of cases) {
      assert.deepEqual(await sqlOf(constrain(constraint)), [
        `ALTER TABLE public.orders\n  ADD CONSTRAINT ${sql}`,
      ])
      const { warnings, losses } = await planOf(constrain(constraint))
      assert.deepEqual([warnings, losses], [[warning], []])
    }
  })

  test("drop-constraint", async () => {
    for (const [of, loss] of [
      ["primary-key", "The primary key one is dropped, with its index."],
      ["unique", "The unique constraint one is dropped, with its index."],
      ["check", "The check one is dropped."],
      ["foreign-key", "The foreign key one is dropped."],
    ] as const) {
      const dropped: StructureChange = { kind: "drop-constraint", relation, name: "one", of }
      assert.deepEqual(await sqlOf(dropped), ["ALTER TABLE public.orders\n  DROP CONSTRAINT one"])
      assert.deepEqual((await planOf(dropped)).losses, [loss])
    }
  })
})

describe("a chosen name", () => {
  /** The name of a check, as it is chosen. */
  async function checkName(condition: string): Promise<string> {
    const [sql = ""] = await sqlOf(constrain({ kind: "check", name: null, condition }))
    return /CONSTRAINT (\S+)/.exec(sql)?.[1] ?? ""
  }

  test("gets a number when it is taken", async () => {
    connection.taken = ["orders_status_idx", "orders_status_idx1"]
    assert.match((await sqlOf(index({})))[0] ?? "", /^CREATE INDEX orders_status_idx2\n/)
  })

  test("is not one that the same table has just received", async () => {
    const check = (name: string | null): NewConstraint => ({
      kind: "check",
      name,
      condition: "a > 0",
    })
    const [sql = ""] = await sqlOf({
      kind: "create-table",
      relation: { schema: "public", name: "t" },
      columns: [column("a", "int")],
      constraints: [check(null), check("t_a_check1"), check(null)],
    })
    assert.deepEqual(
      [...sql.matchAll(/CONSTRAINT (\S+)/g)].map((match) => match[1]),
      ["t_a_check", "t_a_check1", "t_a_check2"],
    )
  })

  test("of a check has the column that it reads, when it is only one", async () => {
    assert.equal(await checkName("STATUS <> 'total' AND status <> ''"), "orders_status_check")
    assert.equal(await checkName('"Status" > 0'), "orders_check")
    assert.equal(await checkName("total > 0 OR status = 'paid'"), "orders_check")
  })

  test("is never longer than the server keeps", async () => {
    const long: RelationRef = { schema: "public", name: "é".repeat(31) }
    connection.taken = [`${"é".repeat(29)}_idx`]
    const keys: NewIndex["keys"] = [{ kind: "column", text: "status", descending: false }]
    const [sql = ""] = await sqlOf({
      kind: "add-index",
      relation: long,
      index: { name: null, unique: false, method: null, keys, condition: null },
    })
    const name = /INDEX "([^"]+)"/.exec(sql)?.[1] ?? ""
    assert.equal(name, `${"é".repeat(29)}_idx1`)
    assert.ok(Buffer.byteLength(name) <= 63)
  })

  test("is asked for when all its numbers are taken", async () => {
    connection.taken = Array.from({ length: 100 }, (_, n) => `orders_status_idx${n === 0 ? "" : n}`)
    assert.equal(
      await refusalOf(index({})),
      "orders_status_idx is taken, and so are the names with a number after it. Type another name.",
    )
  })
})

test("a typed name that the server would cut is refused", async () => {
  const name = "a".repeat(64)
  const expected = `PostgreSQL cuts a name after 63 bytes. Write a shorter one than ${name}.`
  for (const one of [
    add(column(name, "text")),
    change("status", { name }),
    index({ name }),
    { kind: "rename-table", relation, name } as const,
  ]) {
    assert.equal(await refusalOf(one), expected)
  }
})

test("SQL that reaches past its place is refused", async () => {
  const bad = "0; DROP TABLE orders"
  const check: NewConstraint = { kind: "check", name: null, condition: bad }
  const keys: NewIndex["keys"] = [{ kind: "expression", text: bad, descending: false }]
  const cases: readonly (readonly [StructureChange, string])[] = [
    [add(column("note", bad)), "the type of note"],
    [add(column("note", "int", { defaultValue: bad })), "the default of note"],
    [add(column("note", "int", { expression: bad })), "the expression of note"],
    [change("total", { type: bad }), "the type of total"],
    [change("total", { type: "int", convertWith: bad }), "what total is converted with"],
    [change("total", { defaultValue: { sql: bad } }), "the default of total"],
    [constrain(check), "the condition of the check"],
    [index({ keys }), "the expression of the index"],
    [index({ condition: bad }), "the condition of the index"],
  ]
  for (const [one, place] of cases) {
    const message = await refusalOf(one)
    assert.ok(message.startsWith(`Check ${place}. A semicolon ends the statement`), message)
  }
  assert.match(
    await refusalOf(change("total", { defaultValue: { sql: "0, DROP COLUMN id" } })),
    /^Check the default of total\. A comma adds another part/,
  )
})

test("the forms have all that PostgreSQL has", () => {
  const offers = postgresqlStructure.offers(connection.server)
  assert.deepEqual(offers.missing, [])
  assert.equal(offers.indexMethods[0], "btree")
  assert.equal(offers.foreignKeyActions.length, 5)
  assert.ok(offers.conversions && offers.computedColumns)
  assert.ok(offers.indexExpressions && offers.indexConditions)
  assert.equal(new Set(offers.types).size, offers.types.length)
})
