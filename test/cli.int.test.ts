// Runs the command line on a copy of the seed, with Node and as a native executable.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { createSecretStore } from "../src/config/secrets.ts"
import type { ScopedRef } from "../src/core/index.ts"
import { type CliResult, cliProfile, createCliProject, type Env } from "./helpers/cli.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { closedPort } from "./helpers/servers.ts"
import { runInTerminal, withoutTerminal } from "./helpers/terminal.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const server = { url: db.url(), user: "readonly" }
const cli = createCliProject(
  cliProfile("seed", { ...server, readOnly: true }) +
    cliProfile("writable", { ...server, readOnly: false }) +
    cliProfile("down", { ...server, readOnly: true, port: await closedPort() }),
)
const { directory, project, pgpass } = cli

function run(
  args: readonly string[],
  env: Env = { PGPASSWORD: "readonly" },
  input?: string,
): CliResult {
  return cli.run(args, env, input)
}

/** A query takes more or less time, which --summary tells. */
function withoutTime({ status, stdout, stderr }: CliResult): CliResult {
  return { status, stdout, stderr: stderr.replace(/ in \d+ ms$/gm, "") }
}

/** Its second block fails after its first rows. */
const nativeReport = `title = "Shop"
[params]
n = 4
[[blocks]]
title = "Last"
query = "queries/last.sql"
type = "bar"
x = "id"
y = "total"
[[blocks]]
sql = "SELECT n, 100 / (50 - n) AS q FROM generate_series(1, 60) AS n"
type = "table"
[[blocks]]
title = "Statuses"
sql = "SELECT ARRAY['paid', NULL]::order_status[] AS list, NULL AS none"
type = "table"
`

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
    assert.match(stderr, /Did you mean "seed"\? Available profiles: seed, writable, down\./)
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

/** The app as its users run it, built by the first test that needs it. */
const executable = join(directory, "postuisql.exe")

function buildExecutable(): void {
  if (existsSync(executable)) {
    return
  }
  const build = spawnSync(process.execPath, ["scripts/build.ts", "src/main.ts", executable], {
    cwd: root,
    encoding: "utf8",
  })
  assert.equal(build.status, 0, build.stdout + build.stderr)
}

test("the native executable gives the count and the time to a terminal, not to a pipe", {
  skip: withoutTerminal,
}, async () => {
  buildExecutable()
  const errors = join(directory, "stderr")
  const query = `"${executable}" query seed "SELECT id FROM orders ORDER BY id" --limit 3 --format csv`
  /** Runs a command line in a terminal, where only `stdout` and `stderr` say where they go. */
  const inTerminal = async (line: string): Promise<string> => {
    const env = cli.environment({ PGPASSWORD: "readonly" })
    const program = runInTerminal(["sh", "-c", line], { cwd: cli.cwd, env })
    assert.equal(await program.ended, 0, program.output())
    return program.printed()
  }
  const rows = "id\n1\n2\n3\n"
  const summary = /^3 rows \(stopped by --limit, there may be more\) in \d+ ms\n$/

  const shown = await inTerminal(query)
  assert.ok(shown.startsWith(rows), shown)
  assert.match(shown.slice(rows.length), summary)
  // stderr still is the terminal here, as in the command line of a person.
  assert.equal(await inTerminal(`${query} | cat`), rows)
  assert.equal(await inTerminal(`${query} >"${errors}.out"`), "")
  assert.equal(readFileSync(`${errors}.out`, "utf8"), rows)

  await inTerminal(`${query} --summary 2>"${errors}" | cat`)
  assert.match(readFileSync(errors, "utf8"), summary)
})

test("the native executable prints the same as Node", () => {
  buildExecutable()
  writeFileSync(join(cli.cwd, "q.sql"), "\uFEFFSELECT 1 AS n;\n")
  for (const folder of ["queries", "reports"]) {
    mkdirSync(join(cli.cwd, folder))
  }
  writeFileSync(
    join(cli.cwd, "queries", "last.sql"),
    "\uFEFF-- @title Last orders\n-- @param n int = 3\n-- @chart bar x=id y=total\nSELECT id, total FROM orders ORDER BY id DESC LIMIT :n::int;\n",
  )
  writeFileSync(join(cli.cwd, "reports", "shop.toml"), nativeReport)
  for (const [status, args, env, input] of [
    [0, ["profiles", "list"]],
    [0, ["schema", "list", "seed", "--format=csv"]],
    [0, ["schema", "show", "seed", "orders"]],
    [0, ["schema", "show", "seed", "type_samples", "--format=json"]],
    [0, ["schema", "show", "seed", 'public."Odd Names"', "--format=csv"]],
    [2, ["schema", "show", "seed", "event"]],
    [0, ["query", "seed", "SELECT * FROM type_samples", "--format=json"]],
    [0, ["query", "seed", "SELECT * FROM audit.events ORDER BY id", "--limit=3000"]],
    [0, ["query", "seed", "SELECT :a::int[] AS a", "--param=a={1,2}", "--format=json"]],
    [0, ["query", "seed", "-", "--format=csv"], undefined, "SELECT 'é🐘' AS text"],
    [0, ["query", "seed", "--file=q.sql"]],
    [0, ["query", "seed", "--file=q.sql", "--summary"]],
    [0, ["query", "seed", "DO $$ BEGIN RAISE NOTICE 'Hello'; END $$", "--format=json"]],
    [1, ["query", "seed", "SELECT :a, nope", "--param=a=1"]],
    [1, ["query", "writable", "CREATE TABLE public.t ()", "--write"]],
    [2, ["query", "seed", "SELECT :a::int", "--param=a=x"]],
    [2, ["query", "seed", "-"]],
    [4, ["query", "seed", "DELETE FROM orders"]],
    [4, ["query", "writable", "DO $$ BEGIN CREATE TEMP TABLE t (); END $$"]],
    [0, ["snippets", "list"]],
    [0, ["snippets", "list", "--format=json"]],
    [0, ["snippets", "show", "last"]],
    [0, ["snippets", "run", "last", "--profile=seed", "--param=n=2", "--format=json"]],
    [2, ["snippets", "run", "last"]],
    [2, ["snippets", "show", "lats"]],
    [0, ["reports", "list", "--format=json"]],
    [0, ["reports", "show", "shop"]],
    [0, ["reports", "show", "shop", "--format=json"]],
    [1, ["reports", "run", "shop", "--profile=seed"]],
    [1, ["reports", "run", "shop", "--profile=seed", "--format=json"]],
    [1, ["reports", "run", "shop", "--profile=seed", "--format=csv"]],
    [3, ["reports", "run", "shop", "--profile=down"]],
    [3, ["schema", "list", "down"]],
    [3, ["schema", "list", "seed"], {}],
    [3, ["schema", "list", "seed"], { PGPASSWORD: "wrong" }],
  ] as [number, string[], Env?, string?][]) {
    const native = cli.runWith(executable, args, env ?? { PGPASSWORD: "readonly" }, input)
    assert.equal(native.status, status, `${args.join(" ")}: ${native.stderr}`)
    assert.deepEqual(withoutTime(native), withoutTime(run(args, env, input)))
  }
})
