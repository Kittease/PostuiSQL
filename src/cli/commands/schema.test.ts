import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  createFakeServices,
  FakeDatabase,
  type FakeServices,
  fakeColumn,
  fakeTable,
} from "../../core/fakes/index.ts"
import { ConnectionError, PgError } from "../../core/index.ts"
import { runInMemory } from "../testing.ts"
import { commands } from "./index.ts"

function run(argv: readonly string[], services: FakeServices = createFakeServices()) {
  return runInMemory(argv, { commands, services })
}

function documented(name: string): string[] {
  const command = commands.find((candidate) => candidate.name === name)
  return (command?.output ?? []).map((key) => key.name)
}

/** A shop whose names need care. */
function oddServices(): FakeServices {
  const columns = [fakeColumn("id", "bigint")]
  const table = (oid: number, schema: string, name: string) =>
    fakeTable({ oid, schema, name, columns, rows: [] })
  return createFakeServices(
    new FakeDatabase({
      name: "shop",
      tables: [
        table(1, "public", "Odd Names"),
        table(2, "public", "with.dot"),
        table(3, "public", 'a "quote"'),
        table(4, "public", "red\x1b[31m"),
        table(5, "audit", "events"),
        table(6, "sales", "events"),
      ],
      foreignKeys: [],
      enums: [],
    }),
  )
}

describe("schema list", () => {
  test("prints the tables and views with the documented keys", async () => {
    const services = createFakeServices()
    const result = await run(["schema", "list", "shop-local", "--format", "json"], services)
    assert.equal(result.status, 0)
    assert.equal(result.stderr, "")
    const rows: Record<string, unknown>[] = JSON.parse(result.stdout)
    assert.deepEqual(
      rows.map((row) => `${row.schema}.${row.name}`),
      [
        "audit.events",
        "public.customers",
        "public.order_items",
        "public.orders",
        "public.products",
        "public.v_monthly_revenue",
      ],
    )
    assert.deepEqual(rows[3], {
      schema: "public",
      name: "orders",
      kind: "table",
      estimated_rows: 1_000_000,
    })
    assert.equal(rows[5]?.estimated_rows, null)
    assert.deepEqual(Object.keys(rows[0] ?? {}), documented("schema list"))
    assert.equal(services.connections.current, null, "the connection is left open")
  })

  test("keeps one schema when it is named", async () => {
    const audit = await run(["schema", "list", "shop-local", "--schema=audit", "--format=csv"])
    assert.match(
      audit.stdout,
      /^schema,name,kind,estimated_rows\r?\naudit,events,table,48000000\s*$/,
    )
  })

  test("refuses an unknown schema with the available ones", async () => {
    const { status, stdout, stderr } = await run([
      "schema",
      "list",
      "shop-local",
      "--schema=publik",
    ])
    assert.equal(status, 2)
    assert.equal(stdout, "")
    assert.match(stderr, /Did you mean "public"\? Available schemas: audit, public\./)
  })
})

describe("schema show", () => {
  test("gives the columns, keys, foreign keys and indexes as JSON", async () => {
    const result = await run(["schema", "show", "shop-local", "orders", "--format=json"])
    assert.equal(result.status, 0)
    const [orders, ...others] = JSON.parse(result.stdout)
    assert.deepEqual(others, [])
    assert.deepEqual(Object.keys(orders), documented("schema show"))
    assert.deepEqual(orders.columns[0], {
      name: "id",
      type: "bigint",
      nullable: false,
      default: null,
      identity: orders.columns[0].identity,
      generated: false,
    })
    assert.deepEqual(orders.primary_key, { name: "orders_pkey", columns: ["id"] })
    const [outgoing] = orders.foreign_keys
    assert.deepEqual(
      [outgoing.columns, outgoing.to_schema, outgoing.to_table, outgoing.to_columns],
      [["customer_id"], "public", "customers", ["id"]],
    )
    const [incoming] = orders.referenced_by
    assert.deepEqual(
      [incoming.columns, incoming.from_schema, incoming.from_table, incoming.from_columns],
      [["id"], "public", "order_items", ["order_id"]],
    )
    assert.ok(orders.indexes.some((index: { primary: boolean }) => index.primary))
  })

  test("documents every key of the lists", async () => {
    const { stdout } = await run(["schema", "show", "shop-local", "orders", "--format=json"])
    const [orders] = JSON.parse(stdout)
    const output = commands.find((command) => command.name === "schema show")?.output ?? []
    for (const { name, description } of output) {
      const value = Array.isArray(orders[name]) ? orders[name][0] : orders[name]
      if (typeof value === "object" && value !== null) {
        assert.ok(description.includes(Object.keys(value).join(", ")), `${name}: ${description}`)
      }
    }
  })

  describe("row level security", () => {
    const services = () =>
      createFakeServices(
        new FakeDatabase({
          name: "shop",
          tables: [
            fakeTable({
              oid: 1,
              name: "notes",
              columns: [fakeColumn("id", "bigint")],
              rows: [],
              rowSecurity: {
                enabled: true,
                forced: false,
                policies: [
                  {
                    name: "own",
                    permissive: false,
                    roles: ["app", "readonly"],
                    command: "UPDATE",
                    using: "(id > 0)",
                    check: null,
                  },
                ],
              },
            }),
          ],
          foreignKeys: [],
          enums: [],
        }),
      )

    test("is in the JSON, with the documented keys", async () => {
      const argv = ["schema", "show", "shop-local", "notes", "--format=json"]
      const [notes] = JSON.parse((await run(argv, services())).stdout)
      assert.deepEqual(Object.keys(notes), documented("schema show"))
      assert.deepEqual(notes.row_security, { enabled: true, forced: false })
      assert.deepEqual(notes.policies, [
        {
          name: "own",
          command: "UPDATE",
          permissive: false,
          roles: ["app", "readonly"],
          using: "(id > 0)",
          with_check: null,
        },
      ])
      const output = commands.find((command) => command.name === "schema show")?.output ?? []
      const description = output.find(({ name }) => name === "policies")?.description ?? ""
      assert.ok(description.includes(Object.keys(notes.policies[0]).join(", ")), description)
    })

    test("has its sections, which another table does not have", async () => {
      const notes = await run(["schema", "show", "shop-local", "notes"], services())
      assert.match(
        notes.stdout,
        /\n\nRow security:\nenabled +forced on the owner\n[- ]+\nyes +no\n/,
      )
      assert.match(notes.stdout, /\nown +UPDATE +restrictive +app, readonly +\(id > 0\)\n/)
      const orders = await run(["schema", "show", "shop-local", "orders"])
      assert.doesNotMatch(orders.stdout, /Row security|Policies/)
    })
  })

  test("lays a table out in sections, without the empty ones", async () => {
    const orders = await run(["schema", "show", "shop-local", "public.orders"])
    assert.match(orders.stdout, /^public\.orders \(table, about 1000000 rows\)\n/)
    for (const title of ["Columns", "Keys", "Foreign keys", "Referenced by", "Indexes"]) {
      assert.ok(orders.stdout.includes(`\n\n${title}:\n`), title)
    }
    assert.match(orders.stdout, /\ncustomer_id +public\.customers \(id\) /)
    const view = await run(["schema", "show", "shop-local", "v_monthly_revenue"])
    assert.match(view.stdout, /^public\.v_monthly_revenue \(view\)\n\nColumns:\n/)
    assert.doesNotMatch(view.stdout, /Keys:|Referenced|Indexes/)
  })

  test("finds a name as it is written in the catalog, or between double quotes", async () => {
    for (const [typed, name] of [
      ["Odd Names", "Odd Names"],
      ['"Odd Names"', "Odd Names"],
      ['public."Odd Names"', "Odd Names"],
      ['"with.dot"', "with.dot"],
      ['"a ""quote"""', 'a "quote"'],
      ["sales.events", "events"],
    ] as const) {
      const argv = ["schema", "show", "shop-local", typed, "--format=json"]
      const { status, stdout, stderr } = await run(argv, oddServices())
      assert.equal(status, 0, stderr)
      assert.equal(JSON.parse(stdout)[0].name, name)
    }
  })

  test("a name cannot drive the terminal", async () => {
    const { stdout } = await run(["schema", "show", "shop-local", "red\x1b[31m"], oddServices())
    assert.match(stdout, /^public\."red\\x1b\[31m" \(table\)/)
    assert.ok(!stdout.includes("\x1b"))
  })

  test("refuses an unknown table with what it may be", async () => {
    for (const [typed, hint] of [
      ["events", /Did you mean audit\.events or sales\.events\?/],
      ["odd names", /Did you mean public\."Odd Names"\?/],
      ["public.events", /Did you mean audit\.events or sales\.events\?/],
      ["audit.event", /Did you mean audit\.events\?/],
      ["nothing_like_it", /in the database "shop"\. Run postuisql schema list/],
    ] as const) {
      const { status, stdout, stderr } = await run(
        ["schema", "show", "shop-local", typed],
        oddServices(),
      )
      assert.equal(status, 2)
      assert.equal(stdout, "")
      assert.match(stderr, hint)
    }
  })
})

describe("connecting", () => {
  const list = ["schema", "list", "shop-local"]

  test("a missing profile is a usage error, before any connection", async () => {
    const services = createFakeServices()
    const { status, stderr } = await run(["schema", "list", "shop"], services)
    assert.equal(status, 2)
    assert.match(stderr, /Available profiles: shop-local, shop-staging, shop-prod/)
    assert.equal(services.connections.opened.length, 0)
  })

  test("uses the password of the keychain, else the one of the environment or pgpass", async () => {
    const services = createFakeServices()
    services.connections.password = "right"
    services.secrets.fallback = { password: "right", source: "environment" }
    assert.equal((await run(list, services)).status, 0)
    services.secrets.fallback = { password: "right", source: "pgpass" }
    assert.equal((await run(list, services)).status, 0)
    services.secrets.fallback = { password: "wrong", source: "pgpass" }
    await services.secrets.set({ scope: "repo", name: "shop-local" }, "right")
    assert.equal((await run(list, services)).status, 0)
  })

  test("a refused password ends with 3 and says where it came from", async () => {
    const services = createFakeServices()
    services.connections.password = "right"
    services.secrets.fallback = { password: "hunter2", source: "environment" }
    const { status, stdout, stderr } = await run(list, services)
    assert.equal(status, 3)
    assert.equal(stdout, "")
    assert.match(stderr, /password authentication failed.*The password came from PGPASSWORD\./)
    assert.doesNotMatch(stderr, /hunter2/)
  })

  test("without a password it ends with 3 and instructions, also on a terminal", async () => {
    const services = createFakeServices()
    services.connections.failNext(new ConnectionError("password-missing", "Needs a password."))
    const { status, stderr } = await runInMemory(list, {
      commands,
      services,
      terminal: 80,
      stdinTerminal: true,
    })
    assert.equal(status, 3)
    assert.match(stderr, /none was found for the profile "shop-local"/)
    for (const place of [/keychain/, /PGPASSWORD/, /pgpass file/]) {
      assert.match(stderr, place)
    }
  })

  test("any other failure to connect ends with 3, and one after that with 1", async () => {
    const pgError = (code: string) => new PgError({ severity: "FATAL", code, message: "no" })
    for (const error of [
      new ConnectionError("unreachable", "no"),
      pgError("3D000"),
      pgError("53300"),
      new Error("PGCONNECT_TIMEOUT must be a whole number of seconds."),
    ]) {
      const services = createFakeServices()
      services.connections.failNext(error)
      assert.equal((await run(list, services)).status, 3, String(error))
    }
    const services = createFakeServices()
    services.catalog.failNext(pgError("42501"))
    assert.equal((await run(list, services)).status, 1)
    assert.equal(services.connections.current, null, "the connection is left open")
  })
})
