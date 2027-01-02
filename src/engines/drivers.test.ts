// Each call of the services goes to the driver of the engine of its connection, and to no other.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createFakeServices, type FakeServices, FakeTunnel } from "../core/fakes/index.ts"
import {
  ConnectionError,
  type ConnectionTarget,
  type EngineDriver,
  type FoundPassword,
  type Route,
  type SessionOptions,
  type SessionService,
  type StructurePlan,
  type TunnelOptions,
} from "../core/index.ts"
import { driverFactories } from "../generated/drivers.ts"
import { createServerServices, type TunnelOpener } from "./drivers.ts"
import { engines } from "./index.ts"
import { findPassword as findPostgresqlPassword } from "./postgresql/passwords.ts"

const target: ConnectionTarget = {
  host: "localhost",
  port: 5432,
  database: "shop",
  user: "ada",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
}

function driver(
  id: string,
  { connections, catalog, data }: FakeServices,
  findPassword: EngineDriver["findPassword"] = async () => null,
): EngineDriver {
  return { id, connections, catalog, data, findPassword }
}

const noTunnel: TunnelOpener = () => assert.fail("This target has no SSH server.")

const sql = "SELECT id FROM public.customers"

for (const engine of [undefined, "postgresql", "other"]) {
  test(`a target with the engine ${engine} reaches its driver only`, async () => {
    const postgresql = createFakeServices()
    const other = createFakeServices()
    // The order of the drivers means nothing.
    const { connections, catalog, data } = createServerServices(
      [driver("other", other), driver("postgresql", postgresql)],
      noTunnel,
    )
    const [used, unused] = engine === "other" ? [other, postgresql] : [postgresql, other]
    const connection = await connections.connect(
      engine === undefined ? target : { ...target, engine },
      null,
    )
    assert.ok(used.connections.current !== null)
    assert.equal(unused.connections.current, null)

    assert.ok((await catalog.databases(connection)).includes("shop"))
    const { relations } = await catalog.snapshot(connection)
    const customers = relations.find(({ name }) => name === "customers")
    assert.ok(customers !== undefined)
    assert.equal((await catalog.refresh(connection)).relations.length, relations.length)
    assert.ok((await catalog.detail(connection, customers)).indexes.length > 0)
    assert.match(await catalog.ddl(connection, customers), /^CREATE TABLE/)

    const source = await data.open(connection, sql, [], { windowSize: 2 })
    assert.equal((await source.fetch(0, 2)).rows.length, 2)
    assert.deepEqual(await data.apply(connection, []), { ok: true, applied: [] })
    const rows = { relation: customers, columns: customers.columns.slice(0, 1), rows: [] }
    assert.deepEqual(await data.importRows(connection, rows), { ok: true, count: 0 })
    const plan: StructurePlan = {
      before: [],
      statements: [{ sql: "DROP TABLE customers", changes: true }],
      check: null,
      after: [],
      transaction: true,
      unchanged: null,
      losses: [],
      warnings: [],
    }
    assert.deepEqual(await data.changeStructure(connection, plan), { ok: true, warning: null })
    assert.equal(used.data.applied.length, 1)
    assert.equal(unused.data.applied.length, 0)
    assert.deepEqual(used.data.structurePlans, [plan])
    assert.deepEqual(unused.data.structurePlans, [])
  })
}

test("a target of an engine without a driver is refused by its name, and reaches no server", async () => {
  const fakes = createFakeServices()
  const { connections, catalog } = createServerServices([driver("postgresql", fakes)], noTunnel)
  const refused = {
    name: "RefusedError",
    message: 'PostuiSQL does not know the engine "oracle". Use one of these: postgresql.',
  }
  await assert.rejects(connections.connect({ ...target, engine: "oracle" }, null), refused)
  assert.equal(fakes.connections.current, null)
  const connection = await fakes.connections.connect({ ...target, engine: "oracle" }, null)
  await assert.rejects(catalog.snapshot(connection), refused)
})

const behind: ConnectionTarget = { ...target, ssh: "ada@bastion" }

test("a target behind an SSH server reaches no server when its tunnel does not open", async () => {
  const fakes = createFakeServices()
  const reason = new ConnectionError("unreachable", "bastion does not answer.")
  const { connections } = createServerServices([driver("postgresql", fakes)], () =>
    Promise.reject(reason),
  )
  await assert.rejects(connections.connect(behind, "hunter2"), reason)
  await assert.rejects(connections.openTunnel(behind), reason)
  assert.equal(fakes.connections.current, null)
})

describe("backups", () => {
  const request = { kind: "complete", schemas: [], tool: null } as const

  test("go to the engine of the target only", async () => {
    const [postgresql, sqlite] = [createFakeServices(), createFakeServices()]
    const { backups } = createServerServices(
      [
        { ...driver("sqlite", sqlite), backups: sqlite.backups },
        { ...driver("postgresql", postgresql), backups: postgresql.backups },
      ],
      noTunnel,
    )
    const connection = await postgresql.connections.connect(target, null)
    const plan = await backups.prepare(connection, request)
    const sizes: number[] = []
    await backups.write(plan, "hunter2", "/b/shop.dump", { onProgress: (size) => sizes.push(size) })
    assert.deepEqual(postgresql.backups.written, [
      { plan, password: "hunter2", path: "/b/shop.dump" },
    ])
    assert.equal(sizes.at(-1), postgresql.backups.bytes)
    assert.deepEqual([sqlite.backups.requests, sqlite.backups.written], [[], []])
  })

  test("are refused in a sentence by an engine without them", async () => {
    const fakes = createFakeServices()
    for (const { id, name } of engines) {
      const { backups } = createServerServices([driver(id, fakes)], noTunnel)
      const connection = await fakes.connections.connect({ ...target, engine: id }, null)
      const refused = {
        name: "RefusedError",
        message: `PostuiSQL cannot back up a ${name} database yet.`,
      }
      await assert.rejects(backups.prepare(connection, request), refused)
      const plan = await fakes.backups.prepare(connection, request)
      await assert.rejects(backups.write(plan, "hunter2", "/b/shop.dump"), refused)
    }
    assert.deepEqual(fakes.backups.written, [])
  })

  test("never give the password to what has the name of a server behind an SSH server", async () => {
    const fakes = createFakeServices()
    const { backups } = createServerServices(
      [{ ...driver("postgresql", fakes), backups: fakes.backups }],
      noTunnel,
    )
    const connection = await fakes.connections.connect({ ...target, ssh: "ada@bastion" }, null)
    const refused = {
      name: "RefusedError",
      message:
        "PostuiSQL cannot back up a database behind an SSH server yet, and this one is behind ada@bastion.",
    }
    await assert.rejects(backups.prepare(connection, request), refused)
    const plan = await fakes.backups.prepare(connection, request)
    await assert.rejects(backups.write(plan, "hunter2", "/b/shop.dump"), refused)
    assert.deepEqual(fakes.backups.written, [])
  })
})

test("the tunnel is the route of the connection, and is given back when there is none", async () => {
  const fakes = createFakeServices()
  const given: SessionOptions[] = []
  const asked: TunnelOptions[] = []
  const tunnel = new FakeTunnel(behind, false)
  const own = driver("postgresql", fakes)
  const connect: SessionService["connect"] = (wanted, password, options = {}) => {
    given.push(options)
    return fakes.connections.connect(wanted, password)
  }
  const { connections } = createServerServices(
    [{ ...own, connections: { connect } }],
    async (wanted, options) => {
      assert.equal(wanted, behind)
      asked.push(options)
      return tunnel
    },
  )
  const { signal } = new AbortController()
  const options = { signal, timeoutMs: 5, applicationName: "tests", serverOptions: "-c a=b" }
  await connections.connect(behind, null, options)
  assert.deepEqual(asked, [{ signal }])
  const [{ route, ...others } = {}] = given
  assert.deepEqual(others, options)
  assert.equal(await route?.port(), 1)
  assert.equal(await route?.refusal?.(), null)
  // It is for the connection to give it back.
  assert.equal(tunnel.closed, false)
  await route?.close?.()
  assert.equal(tunnel.closed, true)
  tunnel.closed = false

  const reason = new ConnectionError("lost", "The server left.")
  fakes.connections.failNext(reason)
  await assert.rejects(connections.connect(behind, null), reason)
  assert.equal(tunnel.closed, true)
})

test("a tunnel can be held without a connection, and a target without an SSH server has none", async () => {
  const fakes = createFakeServices()
  const asked: TunnelOptions[] = []
  const { connections } = createServerServices(
    [driver("postgresql", fakes)],
    async (wanted, options) => {
      asked.push(options)
      return new FakeTunnel(wanted, false)
    },
  )
  assert.equal(await connections.openTunnel(target, { asks: true }), null)
  assert.deepEqual(asked, [])
  const tunnel = await connections.openTunnel(behind, { asks: true })
  assert.equal(await tunnel?.port(), 1)
  assert.deepEqual(asked, [{ asks: true }])
})

test("PGPASSWORD and the pgpass file are never offered to a target of another engine", async () => {
  const fakes = createFakeServices()
  const asked: string[] = []
  const env = { PGPASSWORD: "of PostgreSQL" }
  const pgpass = async ({ host }: ConnectionTarget) => {
    asked.push(host)
    return "of the file"
  }
  const own: FoundPassword = { password: "of the other", source: "environment" }
  const { findPassword } = createServerServices(
    [
      driver("postgresql", fakes, (wanted) => findPostgresqlPassword(wanted, { env, pgpass })),
      driver("other", fakes, async (wanted) => (wanted.host === "with" ? own : null)),
    ],
    noTunnel,
  )
  assert.deepEqual(await findPassword(target), { password: "of PostgreSQL", source: "environment" })
  env.PGPASSWORD = ""
  assert.deepEqual(await findPassword(target), { password: "of the file", source: "pgpass" })
  asked.length = 0
  env.PGPASSWORD = "of PostgreSQL"
  assert.equal(await findPassword({ ...target, engine: "other" }), null)
  assert.deepEqual(await findPassword({ ...target, host: "with", engine: "other" }), own)
  await assert.rejects(findPassword({ ...target, engine: "oracle" }), /the engine "oracle"/)
  assert.deepEqual(asked, [])
})

for (const engine of ["postgresql", "mysql", "mariadb"]) {
  test(`the route of a call reaches the client of ${engine}`, async () => {
    const reason = new ConnectionError("unreachable", "The way is closed.")
    const { connections } = createServerServices(
      driverFactories.map((create) => create({ warn: assert.fail })),
      noTunnel,
    )
    const route: Route = { port: () => Promise.reject(reason) }
    await assert.rejects(connections.connect({ ...target, engine }, null, { route }), reason)
    // It leads there already, so no tunnel is opened.
    await assert.rejects(connections.connect({ ...behind, engine }, null, { route }), reason)
  })
}

test("every engine has a driver with its id, and no other driver is there", () => {
  const drivers = driverFactories.map((create) => create({ warn: assert.fail }).id)
  assert.deepEqual(drivers.toSorted(), engines.map(({ id }) => id).toSorted())
})
