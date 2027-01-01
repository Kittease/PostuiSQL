// `schema sizes` on fakes. `test/engines/sizes-checks.ts` runs it on the seed of every engine.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { computedField, createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { ConnectionError, PgError, type Row } from "../../core/index.ts"
import { postgresqlEngine } from "../../engines/postgresql/postgresql.engine.ts"
import { runInMemory, type TestProcess } from "../testing.ts"
import { commands } from "./index.ts"

const { sizes } = postgresqlEngine.admin
const header = "schema,name,table,data_bytes,index_bytes,total_bytes,estimated_rows"

function run(args: readonly string[], options: Partial<TestProcess> = {}) {
  return runInMemory(["schema", "sizes", "shop-local", ...args], { commands, ...options })
}

/** Services whose server answers a statement with these columns of text. */
function answering(sql: string | null, names: readonly string[], rows: readonly Row[]) {
  const services = createFakeServices()
  services.shop.respond(sql ?? "", { fields: names.map((name) => computedField(name)), rows })
  return services
}

function tables(rows: readonly Row[]): FakeServices {
  const names = [
    "schema",
    "name",
    "total_mb",
    "data_bytes",
    "index_bytes",
    "total_bytes",
    "estimated_rows",
  ]
  return answering(sizes.tables.sql, names, rows)
}

describe("schema sizes", () => {
  test("prints the documented keys, without the megabytes", async () => {
    const services = tables([["public", "orders", "0.1", "70000", "30000", "100000", null]])
    const { status, stdout, stderr } = await run(["--format=json"], { services })
    assert.deepEqual([status, stderr], [0, ""])
    const rows: readonly Record<string, unknown>[] = JSON.parse(stdout)
    assert.deepEqual(rows, [
      {
        schema: "public",
        name: "orders",
        table: null,
        data_bytes: 70_000,
        index_bytes: 30_000,
        total_bytes: 100_000,
        estimated_rows: null,
      },
    ])
    const { output = [] } = commands.find(({ name }) => name === "schema sizes") ?? {}
    assert.deepEqual(
      Object.keys(rows[0] ?? {}),
      output.map(({ name }) => name),
    )
    assert.equal(services.connections.current, null, "the connection is left open")
  })

  test("finds the columns by their name, and leaves out those that only an engine has", async () => {
    const indexes = answering(
      sizes.indexes.sql,
      ["total_bytes", "table", "name", "schema"],
      [["8192", "orders", "orders_pkey", "public"]],
    )
    const ofIndexes = await run(["--of", "indexes", "--format=csv"], { services: indexes })
    assert.equal(ofIndexes.stdout, `${header}\npublic,orders_pkey,orders,,,8192,\n`)
    const databases = answering(
      sizes.databases.sql,
      ["name", "total_bytes", "free_bytes"],
      [
        ["shop", "8192", "4096"],
        ["secret", null, null],
      ],
    )
    const ofDatabases = await run(["--of=databases", "--format=csv"], { services: databases })
    assert.equal(ofDatabases.stdout, `${header}\n,shop,,,,8192,\n,secret,,,,,\n`)
  })

  test("prints [] when there is nothing, and succeeds", async () => {
    const { status, stdout, stderr } = await run(["--format=json"], { services: tables([]) })
    assert.deepEqual([status, stdout, stderr], [0, "[]\n", ""])
  })

  test("counts the rows on a terminal", async () => {
    const services = tables([["public", "orders", "0.1", "70000", "30000", "100000", "64"]])
    const { stderr } = await run([], { services, terminal: 120, env: { NO_COLOR: "1" } })
    assert.equal(stderr, "1 row in 0 ms\n")
  })

  test("ends with 1 for an error of the server", async () => {
    const services = createFakeServices()
    const message = "permission denied for table innodb_index_stats"
    services.shop.failOn("SELECT", new PgError({ severity: "ERROR", code: "42501", message }))
    const { status, stdout, stderr } = await run(["--of", "indexes"], { services })
    assert.deepEqual([status, stdout], [1, ""])
    assert.equal(stderr, `error: ${message}\ncode: 42501\n`)
    assert.equal(services.connections.current, null, "the connection is left open")
  })

  test("ends with 2 for anything else to list, before it connects", async () => {
    const services = createFakeServices()
    const { status, stdout, stderr } = await run(["--of", "index"], { services })
    assert.deepEqual([status, stdout], [2, ""])
    assert.match(stderr, /--of must be tables, indexes or databases, not "index"\./)
    assert.equal(services.connections.opened.length, 0)
  })

  test("ends with 3 when the server cannot be reached", async () => {
    const services = createFakeServices()
    services.connections.failNext(new ConnectionError("unreachable", "No answer."))
    const { status, stdout, stderr } = await run([], { services })
    assert.deepEqual([status, stdout, stderr], [3, "", "error: No answer.\n"])
  })
})
