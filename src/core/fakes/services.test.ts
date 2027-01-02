import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  type Change,
  ConnectionError,
  findByName,
  isCancelled,
  PgError,
  type Profile,
  RefusedError,
  type Row,
  type Services,
  type StructureFailure,
  type StructurePlan,
} from "../index.ts"
import {
  computedField,
  createFakeServices,
  createShopDatabase,
  type FakeServices,
  fakeColumn,
  fakeTable,
  sampleProfiles,
  sampleSnippets,
} from "./index.ts"

const local = findByName(sampleProfiles, "shop-local") as Profile
const production = findByName(sampleProfiles, "shop-prod") as Profile
const denied = new PgError({ severity: "ERROR", code: "42501", message: "permission denied" })

async function start(profile = local) {
  const services = createFakeServices()
  const connection = await services.connections.connect(profile, null)
  return { services, connection }
}

test("the fakes can be used wherever services are expected, and share nothing", async () => {
  const services: Services = createFakeServices()
  assert.deepEqual(Object.keys(services).sort(), [
    "backups",
    "catalog",
    "clipboard",
    "clock",
    "config",
    "connections",
    "data",
    "externalEditor",
    "files",
    "secrets",
    "shop",
  ])
  const { services: other } = await start()
  await other.config.profiles.remove(local)
  assert.equal((await services.config.profiles.list()).value.length, 3)
  assert.deepEqual(createShopDatabase().records("orders"), other.shop.records("orders"))
})

describe("connections", () => {
  test("open on the database of the profile", async () => {
    const { services, connection } = await start()
    assert.equal(services.connections.current, connection)
    assert.equal(connection.target, local)
    await connection.close()
    assert.equal(services.connections.current, null)
  })

  test("refuse a wrong or missing password and an unknown database", async () => {
    const { connections } = createFakeServices()
    connections.password = "right"
    await assert.rejects(connections.connect(local, "wrong"), { code: "28P01" })
    await assert.rejects(connections.connect(local, null), { problem: "password-missing" })
    await connections.connect(local, "right")
    await assert.rejects(connections.connect({ ...local, database: "nope" }, "right"), {
      code: "3D000",
    })
  })

  test("fail as told, and can be cancelled while they wait", async () => {
    const { connections } = createFakeServices()
    connections.failNext(new ConnectionError("unreachable", "localhost:5432 does not answer."))
    await assert.rejects(connections.connect(local, null), { problem: "unreachable" })
    connections.pause()
    const abort = new AbortController()
    const attempt = connections.connect(local, null, { signal: abort.signal })
    abort.abort()
    await assert.rejects(attempt, isCancelled)
    assert.equal(connections.current, null)
  })

  test("need a tunnel that is held when ssh cannot open one without a question", async () => {
    const { connections } = createFakeServices()
    const behind: Profile = { ...local, ssh: "bastion" }
    assert.equal(await connections.openTunnel(local), null)
    await connections.connect(behind, null)
    connections.tunnelProblem = new ConnectionError("ssh-login", "bastion refused the login.")
    await connections.connect(local, null)
    await assert.rejects(connections.connect(behind, null), { problem: "ssh-login" })
    await assert.rejects(connections.openTunnel(behind), { problem: "ssh-login" })
    const tunnel = await connections.openTunnel(behind, { asks: true })
    await connections.connect(behind, null)
    await assert.rejects(connections.connect({ ...behind, port: 1 }, null), {
      problem: "ssh-login",
    })
    await tunnel?.close()
    await assert.rejects(connections.connect(behind, null), { problem: "ssh-login" })
    assert.deepEqual(
      connections.tunnels.map(({ asks, closed }) => [asks, closed]),
      [[true, true]],
    )
    const signal = AbortSignal.abort()
    await assert.rejects(connections.openTunnel(behind, { asks: true, signal }), isCancelled)
  })
})

describe("catalog", () => {
  test("lists the shop", async () => {
    const { services, connection } = await start()
    const snapshot = await services.catalog.snapshot(connection)
    assert.deepEqual(
      snapshot.relations.map(({ schema, name, kind }) => `${schema}.${name} ${kind}`),
      [
        "audit.events table",
        "public.customers table",
        "public.order_items table",
        "public.orders table",
        "public.products table",
        "public.v_monthly_revenue view",
      ],
    )
    assert.deepEqual(
      snapshot.schemas.filter((schema) => !schema.system).map((schema) => schema.name),
      ["audit", "public"],
    )
    assert.deepEqual(
      snapshot.foreignKeys.map(({ from, columns, to }) => `${from.name}.${columns} ${to.name}`),
      [
        "orders.customer_id customers",
        "order_items.order_id orders",
        "order_items.product_id products",
      ],
    )
    assert.deepEqual(snapshot.enums[0]?.labels.length, 5)
    assert.deepEqual(await services.catalog.databases(connection), ["postgres", "shop"])
  })

  test("sees a new table after a refresh only", async () => {
    const { services, connection } = await start()
    const count = async () => (await services.catalog.snapshot(connection)).relations.length
    assert.equal(await count(), 6)
    services.shop.tables.push(
      fakeTable({
        oid: 17000,
        name: "notes",
        columns: [fakeColumn("body", "text")],
        rows: [["hi"]],
      }),
    )
    assert.equal(await count(), 6)
    await services.catalog.refresh(connection)
    assert.equal(await count(), 7)
    assert.deepEqual((await connection.query("select * from notes"))[0]?.rows, [["hi"]])
  })

  test("gives the detail and the DDL of a relation", async () => {
    const { services, connection } = await start()
    const orders = { schema: "public", name: "orders" }
    const { indexes } = await services.catalog.detail(connection, orders)
    assert.deepEqual(
      indexes.map((index) => index.name),
      ["orders_pkey", "orders_customer_id_idx", "orders_created_at_idx"],
    )
    const ddl = await services.catalog.ddl(connection, orders)
    assert.match(
      ddl,
      /^CREATE TABLE public\.orders \(\n {2}id bigint GENERATED BY DEFAULT AS IDENTITY NOT NULL,/,
    )
    assert.match(ddl, /FOREIGN KEY \(customer_id\) REFERENCES public\.customers \(id\)/)
    const view = { schema: "public", name: "v_monthly_revenue" }
    assert.match(await services.catalog.ddl(connection, view), /^CREATE VIEW .* AS\nSELECT/)
    await assert.rejects(services.catalog.detail(connection, { schema: "public", name: "nope" }), {
      code: "42P01",
    })
  })

  test("fails as told and on a closed connection", async () => {
    const { services, connection } = await start()
    services.catalog.failNext(denied)
    await assert.rejects(services.catalog.snapshot(connection), denied)
    await connection.close()
    await assert.rejects(services.catalog.snapshot(connection), { problem: "closed" })
  })
})

describe("data sources", () => {
  test("fetch windows and count", async () => {
    const { services, connection } = await start()
    const source = await services.data.open(connection, "SELECT * FROM audit.events;")
    assert.equal(source.fields.length, 5)
    assert.equal(source.command, null)
    const window = await source.fetch(4990, 50)
    assert.equal(window.offset, 4990)
    assert.deepEqual([window.rows.length, window.rows[0]?.[0]], [10, "4991"])
    assert.deepEqual((await source.fetch(9000, 50)).rows, [])
    assert.equal(await source.estimateCount(), 48_000_000)
    assert.equal(await source.countRows(), 5000)
  })

  test("estimate the rows of a filtered statement and bind its parameters", async () => {
    const { services, connection } = await start()
    const sql = "SELECT * FROM orders WHERE id <= $1"
    const source = await services.data.open(connection, sql, ["1010"])
    assert.equal(await source.estimateCount(), 10)
    assert.equal((await source.fetch(0, 100)).rows.length, 10)
  })

  test("run a statement without windows once, and keep a part of its rows", async () => {
    const { services, connection } = await start()
    const sql = "UPDATE orders SET total = 0 RETURNING id"
    const rows = Array.from({ length: 1200 }, (_, index) => [String(index)])
    services.shop.respond(sql, { fields: [computedField("id", 20)], rows, command: "UPDATE 1200" })
    const source = await services.data.open(connection, sql)
    assert.deepEqual([source.command, source.truncated], ["UPDATE 1200", true])
    assert.equal((await source.fetch(990, 50)).rows.length, 10)
    source.refresh(([id]) => (id === "0" ? null : ["new"]))
    assert.deepEqual((await source.fetch(0, 1)).rows, [["new"]])
    assert.equal(await source.countRows(), 999)
    assert.equal(services.connections.current?.statements.length, 1)
  })

  test("measure the time of the last window", async () => {
    const { services, connection } = await start()
    const source = await services.data.open(connection, "SELECT * FROM orders")
    services.connections.current?.pause()
    const window = source.fetch(0, 10)
    services.clock.advance(42)
    services.connections.current?.resume()
    await window
    assert.equal(source.lastDurationMs, 42)
    services.connections.current?.pause()
    const count = source.countRows()
    services.clock.advance(100)
    services.connections.current?.resume()
    await count
    assert.equal(source.lastDurationMs, 42)
  })

  test("raise errors, and stop when cancelled or closed", async () => {
    const { services, connection } = await start()
    await assert.rejects(services.data.open(connection, "SELECT * FROM nope"), { code: "42P01" })
    const source = await services.data.open(connection, "SELECT * FROM orders")
    services.connections.current?.failNext(denied)
    await assert.rejects(source.fetch(0, 10), denied)
    services.connections.current?.pause()
    const abort = new AbortController()
    const count = source.countRows({ signal: abort.signal })
    abort.abort()
    await assert.rejects(count, isCancelled)
    const window = source.fetch(0, 10)
    await source.close()
    await assert.rejects(window, isCancelled)
    await assert.rejects(source.fetch(0, 10), { problem: "closed" })
    assert.equal(connection.closed, false)
  })
})

describe("applying changes", () => {
  const orders = { schema: "public", name: "orders" }
  const key = [{ column: "id", value: "1042" }]
  const order = (services: FakeServices, id: string) =>
    services.shop.records("orders").find((record) => record.id === id)
  const update = (from: string | null, to: string | null): Change => ({
    kind: "update",
    id: "u",
    relation: orders,
    key,
    edits: [{ column: "total", from, to: { kind: "value", value: to } }],
  })
  const insert: Change = {
    kind: "insert",
    id: "i",
    relation: orders,
    values: [
      { column: "customer_id", to: { kind: "value", value: "17" } },
      { column: "total", to: { kind: "value", value: "10.00" } },
      { column: "status", to: { kind: "default" } },
      { column: "items", to: { kind: "value", value: "{}" } },
    ],
  }

  test("writes inserts, updates and deletes, and returns the rows", async () => {
    const { services, connection } = await start()
    const total = order(services, "1042")?.total ?? null
    const remove: Change = {
      kind: "delete",
      id: "d",
      relation: orders,
      key: [{ column: "id", value: "1001" }],
      original: [{ column: "status", value: order(services, "1001")?.status ?? null }],
    }
    const changes = [insert, update(total, "1.50"), remove]
    const result = await services.data.apply(connection, changes)
    assert.ok(result.ok)
    assert.deepEqual(
      result.applied.map(({ changeId, row }) => [changeId, row?.[0]?.value ?? null]),
      [
        ["i", "1065"],
        ["u", "1042"],
        ["d", null],
      ],
    )
    assert.deepEqual(order(services, "1065"), {
      id: "1065",
      customer_id: "17",
      status: "pending",
      total: "10.00",
      currency: "EUR",
      items: "{}",
      shipped_at: null,
      created_at: "2026-12-30 12:00:00+00",
    })
    assert.equal(order(services, "1042")?.total, "1.50")
    assert.equal(order(services, "1001"), undefined)
    assert.deepEqual(services.data.applied, [changes])
    const read = await connection.query("select total from orders where id = 1042")
    assert.deepEqual(read[0]?.rows, [["1.50"]])
  })

  test("writes nothing when a row changed or vanished", async () => {
    const { services, connection } = await start()
    const result = await services.data.apply(connection, [insert, update("0.00", "1.50")])
    assert.ok(!result.ok)
    assert.deepEqual([result.problem, result.changeId, result.column], ["conflict", "u", "total"])
    assert.match(result.message, /id 1042 was changed elsewhere/)
    assert.equal(services.shop.records("orders").length, 64)
    const gone: Change = {
      kind: "delete",
      id: "d",
      relation: orders,
      key: [{ column: "id", value: "9" }],
      original: [],
    }
    const missing = await services.data.apply(connection, [gone])
    assert.ok(!missing.ok)
    assert.deepEqual([missing.problem, missing.column], ["conflict", null])
  })

  test("reports the constraints that are violated", async () => {
    const { services, connection } = await start()
    const total = order(services, "1042")?.total ?? null
    const empty = await services.data.apply(connection, [update(total, null)])
    assert.ok(!empty.ok)
    assert.deepEqual(
      [empty.problem, empty.column, empty.error?.code],
      ["constraint", "total", "23502"],
    )
    const taken: Change = {
      ...insert,
      values: [...insert.values, { column: "id", to: { kind: "value", value: "1042" } }],
    }
    const duplicate = await services.data.apply(connection, [taken])
    assert.ok(!duplicate.ok)
    assert.equal(duplicate.error?.constraint, "orders_pkey")
    assert.equal(services.shop.records("orders").length, 64)
  })

  test("reports the error it is told to raise", async () => {
    const { services, connection } = await start()
    services.data.failNext(denied)
    const result = await services.data.apply(connection, [insert])
    assert.ok(!result.ok)
    assert.deepEqual([result.problem, result.error], ["permission", denied])
    services.connections.current?.failNext(new ConnectionError("lost", "Gone."))
    await assert.rejects(services.data.apply(connection, [insert]), { problem: "lost" })
  })

  test("rejects as cancelled when the signal is aborted, and writes nothing", async () => {
    const { services, connection } = await start()
    services.data.pause()
    const controller = new AbortController()
    const applying = services.data.apply(connection, [insert], { signal: controller.signal })
    controller.abort()
    await assert.rejects(applying, isCancelled)
    assert.equal(services.shop.records("orders").length, 64)
  })

  test("refuses on a read-only profile", async () => {
    const { services, connection } = await start(production)
    await assert.rejects(services.data.apply(connection, [insert]), RefusedError)
    assert.deepEqual(services.connections.current?.statements, [])
  })
})

describe("importing rows", () => {
  const relationOf = ({ shop }: FakeServices) => {
    const relation = shop.find("customers")?.relation
    assert.ok(relation !== undefined)
    return relation
  }
  const rowsOf = (services: FakeServices, names: readonly string[], rows: readonly Row[]) => {
    const relation = relationOf(services)
    const columns = relation.columns.filter(({ name }) => names.includes(name))
    return { relation, columns, rows }
  }
  const required = ["id", "email", "name", "country"]
  const row = (id: number): Row => [`${id}`, `${id}@example.com`, "Ada", "FR"]

  test("writes every row, or none and names the one at fault", async () => {
    const { services, connection } = await start()
    const count = services.shop.records("customers").length
    const good = rowsOf(services, required, [row(900), row(901)])
    assert.deepEqual(await services.data.importRows(connection, good), { ok: true, count: 2 })
    assert.equal(services.shop.records("customers").length, count + 2)
    const bad = rowsOf(services, required, [row(902), row(900)])
    const failure = await services.data.importRows(connection, bad)
    assert.ok(!failure.ok)
    assert.deepEqual([failure.firstRow, failure.lastRow], [2, 2])
    assert.equal(services.shop.records("customers").length, count + 2)
  })

  test("tells its progress, and can be cancelled while it waits", async () => {
    const { services, connection } = await start()
    const count = services.shop.records("customers").length
    const rows = rowsOf(
      services,
      required,
      Array.from({ length: 1200 }, (_, index) => row(1000 + index)),
    )
    const controller = new AbortController()
    const progress: number[] = []
    const work = services.data.importRows(connection, rows, {
      signal: controller.signal,
      onProgress: (one) => {
        progress.push(one.rows)
        if (one.rows === 1000) {
          services.data.pause()
          controller.abort()
        }
      },
    })
    await assert.rejects(work, isCancelled)
    assert.deepEqual(progress, [0, 500, 1000])
    assert.equal(services.shop.records("customers").length, count)
  })

  test("refuses on a read-only profile", async () => {
    const { services, connection } = await start(production)
    const rows = rowsOf(services, required, [row(900)])
    await assert.rejects(services.data.importRows(connection, rows), RefusedError)
  })
})

describe("changing a table", () => {
  const plan: StructurePlan = {
    before: [],
    statements: [{ sql: "DROP TABLE orders", changes: true }],
    check: null,
    after: [],
    transaction: true,
    unchanged: null,
    losses: ["The table orders is dropped."],
    warnings: [],
  }

  test("keeps the plan, and leaves the shop as it is", async () => {
    const { services, connection } = await start()
    const result = await services.data.changeStructure(connection, plan)
    assert.deepEqual(result, { ok: true, warning: null })
    assert.deepEqual(services.data.structurePlans, [plan])
    assert.ok(services.shop.find("orders") !== null)
  })

  test("fails as told, once", async () => {
    const { services, connection } = await start()
    services.data.failNext(denied)
    assert.deepEqual(await services.data.changeStructure(connection, plan), {
      ok: false,
      message: "permission denied. Nothing was changed.",
      statement: 0,
      kept: 0,
      error: denied,
    })
    const partial: StructureFailure = {
      ok: false,
      message: "1 statement of 2 had run, and what it changed stays.",
      statement: 1,
      kept: 1,
      error: null,
    }
    services.data.structureFailure = partial
    assert.deepEqual(await services.data.changeStructure(connection, plan), partial)
    services.data.structureWarning = "Connect again."
    assert.deepEqual(await services.data.changeStructure(connection, plan), {
      ok: true,
      warning: "Connect again.",
    })
    assert.equal(services.data.structurePlans.length, 3)
  })

  test("can be cancelled, or lose its connection, while it waits", async () => {
    const { services, connection } = await start()
    services.data.pause()
    const controller = new AbortController()
    const { signal } = controller
    const changing = services.data.changeStructure(connection, plan, { signal })
    controller.abort()
    await assert.rejects(changing, isCancelled)
    services.data.resume()

    services.connections.current?.pause()
    const lost = services.data.changeStructure(connection, plan)
    await new Promise(setImmediate)
    services.connections.current?.drop()
    await assert.rejects(lost, { problem: "lost", message: /The table may have been changed/ })
  })

  test("is refused on a read-only profile and in a transaction", async () => {
    const reading = await start(production)
    await assert.rejects(
      reading.services.data.changeStructure(reading.connection, plan),
      RefusedError,
    )
    const { services, connection } = await start()
    await connection.query("BEGIN")
    await assert.rejects(services.data.changeStructure(connection, plan), RefusedError)
    assert.deepEqual(services.data.structurePlans, [])
  })
})

describe("config", () => {
  test("saves, renames and removes items by scope and name", async () => {
    const { profiles } = createFakeServices().config
    const names = async () =>
      (await profiles.list()).value.map(({ scope, name }) => `${scope}/${name}`)
    await profiles.save({ ...local, scope: "user" })
    await profiles.save({ ...local, port: 5433 })
    assert.deepEqual(await names(), [
      "repo/shop-local",
      "repo/shop-staging",
      "user/shop-prod",
      "user/shop-local",
    ])
    assert.equal(findByName((await profiles.list()).value, "shop-local")?.port, 5433)
    await assert.rejects(profiles.create(local), /already used/)
    await profiles.create({ ...local, name: "new" })
    await profiles.remove({ scope: "repo", name: "new" })
    await assert.rejects(profiles.rename(local, "shop-staging"), /already used/)
    await assert.rejects(profiles.rename({ scope: "user", name: "nope" }, "x"), /no nope/)
    await profiles.rename(local, "shop-dev")
    await profiles.remove(production)
    await profiles.remove(production)
    assert.deepEqual(await names(), ["repo/shop-dev", "repo/shop-staging", "user/shop-local"])
  })

  test("renaming an item changes nothing but its name", async () => {
    const { profiles, snippets, reports } = createFakeServices().config
    for (const store of [profiles, snippets, reports]) {
      const [before, ...others] = (await store.list()).value
      assert.ok(before)
      await store.rename(before, "renamed")
      assert.deepEqual((await store.list()).value, [{ ...before, name: "renamed" }, ...others])
    }
  })

  test("reports problems and settings as told", async () => {
    const { config } = createFakeServices()
    const problem = { file: "profiles.toml", line: 3, key: null, message: "Unexpected text." }
    config.profiles.problems = [problem]
    assert.deepEqual((await config.profiles.list()).problems, [problem])
    assert.equal((await config.settings()).value.grid.windowSize, 200)
    config.snippets.failNext(new Error("disk full"))
    await assert.rejects(config.snippets.save(sampleSnippets[0] as never), /disk full/)
  })

  test("the fake shop answers every sample snippet and report block", async () => {
    const { services, connection } = await start()
    const snippets = (await services.config.snippets.list()).value
    for (const snippet of snippets) {
      const source = await services.data.open(connection, snippet.text)
      assert.ok((await source.fetch(0, 5)).rows.length > 0, snippet.name)
    }
    for (const report of (await services.config.reports.list()).value) {
      for (const { source, chart, title } of report.blocks) {
        const sql = source.kind === "sql" ? source.sql : findByName(snippets, source.name)?.text
        const data = await services.data.open(connection, sql as string)
        const columns = data.fields.map((field) => field.name)
        for (const column of chart.x === null ? chart.y : [chart.x, ...chart.y]) {
          assert.ok(columns.includes(column), `${title} has no column ${column}`)
        }
      }
    }
  })
})

describe("backups", () => {
  const request = { kind: "complete", schemas: ["sales"], tool: null } as const

  test("are files that never replace another one", async () => {
    const { services, connection } = await start()
    const { backups, files } = services
    backups.said = "a circular foreign key"
    const plan = await backups.prepare(connection, request)
    assert.equal(plan.target, local)
    assert.deepEqual([plan.madeBy, plan.schemas], ["pg_dump 18.6", ["sales"]])
    const said: string[] = []
    const onWarning = (message: string) => said.push(message)
    await backups.write(plan, null, "/b/shop.dump", { onWarning })
    assert.deepEqual(said, ["a circular foreign key"])
    assert.equal(await files.readText("/b/shop.dump"), "backup of shop")
    await assert.rejects(backups.write(plan, null, "/b/shop.dump"), /already there/)
    assert.equal(backups.written.length, 1)
  })

  test("can fail, and be cancelled while they show their size", async () => {
    const { services, connection } = await start()
    const { backups, files } = services
    backups.failNext(new Error("pg_dump was not found."))
    await assert.rejects(backups.prepare(connection, request), /not found/)
    const plan = await backups.prepare(connection, request)
    backups.pause()
    const controller = new AbortController()
    const sizes: number[] = []
    const onProgress = (bytes: number) => sizes.push(bytes)
    const { signal } = controller
    const writing = backups.write(plan, null, "/b/shop.dump", { signal, onProgress })
    controller.abort()
    await assert.rejects(writing, isCancelled)
    assert.deepEqual(sizes, [6_500_000])
    assert.deepEqual(await files.list("/b"), [])
  })
})

describe("system", () => {
  test("the keychain comes before the fallback", async () => {
    const { secrets } = createFakeServices()
    assert.equal(await secrets.find(local, local), null)
    secrets.fallback = { password: "from-file", source: "pgpass" }
    await secrets.set(local, "saved")
    assert.deepEqual(await secrets.find(local, local), { password: "saved", source: "keychain" })
    assert.deepEqual(await secrets.find(local, null), secrets.fallback)
    await secrets.remove(local)
    assert.equal(await secrets.get(local), null)
  })

  test("a missing keychain says why", async () => {
    const { secrets } = createFakeServices()
    secrets.state = { available: false, reason: "No keychain is running." }
    assert.deepEqual(await secrets.status(), secrets.state)
    await assert.rejects(secrets.set(local, "saved"), /No keychain is running/)
    assert.equal(await secrets.get(local), null)
  })

  test("the clipboard keeps the last text", async () => {
    const { clipboard } = createFakeServices()
    await clipboard.write("1042")
    assert.equal(clipboard.text, "1042")
  })

  test("the clipboard is read, also while a text is being copied, or says why not", async () => {
    const { clipboard } = createFakeServices()
    clipboard.text = "of another program"
    assert.equal(clipboard.read(), "of another program")
    clipboard.pause()
    const written = clipboard.write("1042")
    assert.equal(clipboard.read(), "1042")
    clipboard.resume()
    await written
    assert.equal(clipboard.read(), "1042")
    clipboard.unreadable = "No tool can read it."
    assert.throws(() => clipboard.read(), /No tool can read it/)
  })

  test("the external editor gives the text back, or what the test says", async () => {
    const { externalEditor } = createFakeServices()
    assert.deepEqual(await externalEditor.edit("select 1", null), { saved: true, text: "select 1" })
    externalEditor.answer = () => ({ saved: false, reason: "The editor failed." })
    assert.deepEqual(await externalEditor.edit("select 2", "vim"), {
      saved: false,
      reason: "The editor failed.",
    })
    assert.deepEqual(externalEditor.calls, [
      { text: "select 1", command: null },
      { text: "select 2", command: "vim" },
    ])
  })

  test("the clock calls back in order, only when it is moved", () => {
    const { clock } = createFakeServices()
    const start = clock.now()
    const calls: [string, number][] = []
    const note = (name: string) => () => calls.push([name, clock.now() - start])
    clock.after(200, note("late"))
    clock.after(100, () => {
      note("early")()
      clock.after(50, note("nested"))
    })
    clock.after(120, note("stopped"))()
    clock.advance(99)
    assert.deepEqual(calls, [])
    clock.advance(101)
    assert.deepEqual(calls, [
      ["early", 100],
      ["nested", 150],
      ["late", 200],
    ])
  })

  test("files are read, written, listed and removed", async () => {
    const { files } = createFakeServices()
    assert.equal(await files.readText("/tmp/a.sql"), null)
    await files.writeText("/tmp/a.sql", "select 1")
    await files.appendText("/tmp/a.sql", ";\n")
    await files.appendText("/tmp/sub/b.sql", "select 2")
    assert.equal(await files.readText("/tmp/a.sql"), "select 1;\n")
    assert.deepEqual(await files.list("/tmp"), [
      { name: "a.sql", kind: "file" },
      { name: "sub", kind: "directory" },
    ])
    await files.remove("/tmp/a.sql")
    assert.equal(await files.readText("/tmp/a.sql"), null)
    assert.deepEqual(await files.list("/nowhere"), [])
  })

  test("files are found in their folder with the separator of each system", async () => {
    const { files } = createFakeServices()
    for (const slash of ["/", "\\"]) {
      const folder = ["", "home", slash === "/" ? "ada" : "bob"].join(slash)
      await files.writeText([folder, "out", "a.csv"].join(slash), "")
      assert.equal(await files.kindOf(folder), "directory")
      assert.equal(await files.kindOf(folder.slice(0, -1)), null)
      assert.deepEqual(await files.list(folder), [{ name: "out", kind: "directory" }])
      assert.deepEqual(await files.list(folder + slash), await files.list(folder))
    }
  })
})
