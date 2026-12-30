// Runs the command line on a copy of the seed, with Node and as a native executable.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { createSecretStore } from "../src/config/secrets.ts"
import type { ScopedRef } from "../src/core/index.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { closedPort } from "./helpers/servers.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const db = createTestDatabase()
const directory = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
after(() => rmSync(directory, { recursive: true, force: true }))

const project = join(directory, "project")
const home = join(directory, "home")
const pgpass = join(directory, "pgpass")
mkdirSync(join(project, ".postuisql"), { recursive: true })
mkdirSync(home)
const { hostname, port } = new URL(db.url())

function profile(name: string, serverPort: number | string): string {
  return `[profiles.${name}]\nhost = "${hostname}"\nport = ${serverPort}\ndatabase = "${db.name}"\nuser = "readonly"\nread_only = true\n`
}
writeFileSync(
  join(project, ".postuisql", "profiles.toml"),
  profile("seed", port) + profile("down", await closedPort()),
)

type Env = Record<string, string | undefined>

/** The environment without the passwords of whoever runs the tests. */
function environment(changes: Env): Env {
  const env: Env = { ...process.env, HOME: home, USERPROFILE: home, PGPASSFILE: pgpass, ...changes }
  if (changes.PGPASSWORD === undefined) {
    delete env.PGPASSWORD
  }
  return env
}

function runWith(command: string, args: readonly string[], env: Env) {
  const { status, stdout, stderr } = spawnSync(command, args, {
    // Below the project: its .postuisql directory is found by going up.
    cwd: join(project, ".postuisql"),
    encoding: "utf8",
    env: environment(env),
    timeout: 60_000,
  })
  return { status, stdout, stderr }
}

function run(args: readonly string[], env: Env = { PGPASSWORD: "readonly" }) {
  return runWith(process.execPath, [join(root, "src", "main.ts"), ...args], env)
}

describe("against the seed", () => {
  test("schema show lists every column with its type, and the foreign keys", () => {
    const { status, stdout, stderr } = run(["schema", "show", "seed", "orders", "--format", "json"])
    assert.equal(status, 0, stderr)
    assert.equal(stderr, "")
    const [orders] = JSON.parse(stdout)
    assert.deepEqual(
      orders.columns.map((column: { name: string; type: string }) => [column.name, column.type]),
      [
        ["id", "bigint"],
        ["customer_id", "bigint"],
        ["status", "order_status"],
        ["total", "numeric(10,2)"],
        ["currency", "character(3)"],
        ["details", "jsonb"],
        ["shipped_at", "timestamp with time zone"],
        ["created_at", "timestamp with time zone"],
        ["updated_at", "timestamp with time zone"],
      ],
    )
    assert.deepEqual(orders.primary_key, { name: "orders_pkey", columns: ["id"] })
    assert.deepEqual(orders.foreign_keys, [
      {
        name: "orders_customer_id_fkey",
        columns: ["customer_id"],
        to_schema: "public",
        to_table: "customers",
        to_columns: ["id"],
        on_update: "no-action",
        on_delete: "no-action",
      },
    ])
    assert.deepEqual(
      orders.referenced_by.map((key: { from_table: string }) => key.from_table),
      ["order_items", "order_lines"],
    )
    assert.deepEqual(
      orders.indexes.map((index: { name: string }) => index.name),
      ["orders_pkey", "orders_created_at_idx", "orders_customer_id_idx", "orders_pending_idx"],
    )
  })

  test("schema show keeps the order of a composite foreign key", () => {
    const { stdout } = run(["schema", "show", "seed", "order_line_returns", "--format=json"])
    const [key] = JSON.parse(stdout)[0].foreign_keys
    assert.deepEqual(
      [key.columns, key.to_table, key.to_columns],
      [["order_id", "line_number"], "order_lines", ["order_id", "line_number"]],
    )
  })

  test("schema list hides the schemas of PostgreSQL unless one is named", () => {
    const names = (...args: string[]): string[] => {
      const { stdout } = run(["schema", "list", "seed", "--format=json", ...args])
      return JSON.parse(stdout).map((row: { name: string }) => row.name)
    }
    const all = names()
    assert.ok(all.includes("orders") && all.includes("events") && all.includes("Odd Names"))
    assert.ok(!all.includes("pg_class") && !all.includes("tables"))
    assert.deepEqual(names("--schema", "audit"), ["events"])
    assert.ok(names("--schema", "pg_catalog").includes("pg_class"))
  })
})

describe("exit codes", () => {
  test("a missing profile ends with 2 and names the available ones", () => {
    const { status, stdout, stderr } = run(["schema", "list", "sede"])
    assert.deepEqual([status, stdout], [2, ""])
    assert.match(stderr, /Did you mean "seed"\? Available profiles: seed, down\./)
  })

  test("a server that cannot be reached ends with 3", () => {
    const { status, stdout, stderr } = run(["schema", "list", "down"])
    assert.deepEqual([status, stdout], [3, ""])
    assert.match(stderr, /refused the connection/)
  })
})

describe("the password", () => {
  const list = ["schema", "list", "seed", "--schema=audit", "--format=csv"]

  test("without any, the command ends with 3 and instructions instead of waiting", () => {
    const { status, stdout, stderr } = run(list, {})
    assert.deepEqual([status, stdout], [3, ""])
    assert.match(stderr, /Set PGPASSWORD, or add a line .* to the pgpass file/)
  })

  test("a wrong one ends with 3 and is not shown", () => {
    const { status, stderr } = run(list, { PGPASSWORD: "hunter2" })
    assert.equal(status, 3)
    assert.match(stderr, /The password came from PGPASSWORD/)
    assert.doesNotMatch(stderr, /hunter2/)
  })

  test("comes from the pgpass file, unless others can read it", (t) => {
    writeFileSync(pgpass, `${hostname}:${port}:*:readonly:readonly\n`, { mode: 0o600 })
    t.after(() => rmSync(pgpass))
    const found = run(list, {})
    assert.equal(found.status, 0, found.stderr)
    if (process.platform !== "win32") {
      chmodSync(pgpass, 0o644)
      const ignored = run(list, {})
      assert.equal(ignored.status, 3)
      assert.match(ignored.stderr, /^warning: The password file .* was ignored/)
    }
  })

  test("comes from the keychain of the system", async (t) => {
    // The keychain of macOS is below the real home directory.
    const env = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
    const store = createSecretStore({ repository: project, pgpass: async () => null })
    const key: ScopedRef = { scope: "repo", name: "seed" }
    try {
      await store.set(key, "readonly")
    } catch (error) {
      t.skip(`This system cannot save a password: ${error}`)
      return
    }
    t.after(() => store.remove(key))
    const { status, stderr } = run(list, env)
    assert.equal(status, 0, stderr)
  })
})

test("the native executable prints the same as Node", () => {
  const executable = join(directory, "postuisql.exe")
  const build = spawnSync(process.execPath, ["scripts/build.ts", "src/main.ts", executable], {
    cwd: root,
    encoding: "utf8",
  })
  assert.equal(build.status, 0, build.stdout + build.stderr)
  for (const [status, args, env] of [
    [0, ["profiles", "list"]],
    [0, ["schema", "list", "seed", "--format=csv"]],
    [0, ["schema", "show", "seed", "orders"]],
    [0, ["schema", "show", "seed", "type_samples", "--format=json"]],
    [0, ["schema", "show", "seed", 'public."Odd Names"', "--format=csv"]],
    [2, ["schema", "show", "seed", "event"]],
    [3, ["schema", "list", "down"]],
    [3, ["schema", "list", "seed"], {}],
    [3, ["schema", "list", "seed"], { PGPASSWORD: "wrong" }],
  ] as [number, string[], Env?][]) {
    const native = runWith(executable, args, env ?? { PGPASSWORD: "readonly" })
    assert.equal(native.status, status, `${args.join(" ")}: ${native.stderr}`)
    assert.deepEqual(native, run(args, env))
  }
})
