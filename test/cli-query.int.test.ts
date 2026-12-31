// Runs `postuisql query` on a copy of the seed. `test/cli.int.test.ts` compares the native
// executable with Node.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { closeSync, openSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { cliProfile, createCliProject } from "./helpers/cli.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { timeLimit } from "./helpers/speed.ts"

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url))
const db = createTestDatabase()
db.psql(
  "CREATE TABLE notes (id int PRIMARY KEY, text text UNIQUE DEFERRABLE INITIALLY DEFERRED, CHECK (id > 0))",
)
const server = { url: db.url(), user: "postuisql" }
const cli = createCliProject(
  cliProfile("seed", { ...server, readOnly: false }) +
    cliProfile("frozen", { ...server, readOnly: true }),
)
const password = { PGPASSWORD: "postuisql" }

function query(args: readonly string[], input?: string) {
  return cli.run(["query", ...args], password, input)
}

describe("what is printed", () => {
  test("select 1 as n is [{n: 1}] in JSON, and nothing else is written to a pipe", () => {
    const { status, stdout, stderr } = query(["seed", "select 1 as n", "--format", "json"])
    assert.deepEqual([status, stdout], [0, '[{"n":1}]\n'])
    assert.equal(stderr, "")
  })

  test("the values of the types of the database", () => {
    const sql =
      "SELECT ARRAY['paid', NULL]::order_status[] AS list, 9007199254740993 AS big, true AS yes, NULL AS none"
    const { stdout, stderr } = query(["seed", sql, "--format=json"])
    assert.equal(
      stdout,
      '[{"list":["paid",null],"big":9007199254740993,"yes":true,"none":null}]\n',
      stderr,
    )
  })

  test("the notices are on stderr, also those before an error", () => {
    const sql =
      "DO $$ BEGIN RAISE NOTICE 'one'; RAISE EXCEPTION 'broken' USING HINT = 'Mend it.'; END $$"
    const { status, stdout, stderr } = query(["seed", sql])
    assert.deepEqual([status, stdout], [1, ""])
    assert.match(stderr, /^notice: one\nerror: broken\ncode: P0001\nhint: Mend it\.\ncontext: /)
  })

  test("the SQL of a file and of stdin", () => {
    writeFileSync(join(cli.cwd, "q.sql"), "-- One\nSELECT :a::int + 1 AS n;\n")
    for (const [args, input] of [
      [["--file", "q.sql"], ""],
      [["-"], "SELECT :a::int + 1 AS n"],
    ] as const) {
      const { stdout, stderr } = query(["seed", ...args, "--param=a=1", "--format=csv"], input)
      assert.equal(stdout, "n\n2\n", stderr)
    }
  })
})

describe("writing", () => {
  const insert = "INSERT INTO notes VALUES (1, 'first')"
  const count = (where = "true") => db.psql(`SELECT count(*) FROM notes WHERE ${where}`)

  test("an INSERT needs --write, which a read-only profile refuses", () => {
    const refused = query(["seed", insert])
    assert.deepEqual([refused.status, refused.stdout], [4, ""])
    assert.match(refused.stderr, /Add --write/)
    for (const args of [[insert], [insert, "--write"]]) {
      const frozen = query(["frozen", ...args])
      assert.equal(frozen.status, 4)
      assert.match(frozen.stderr, /read-only/)
    }
    assert.equal(count(), "0")

    const written = query(["seed", insert, "--write", "--summary"])
    assert.equal(written.status, 0, written.stderr)
    assert.match(written.stderr, /^INSERT: 1 row in /)
    assert.equal(count(), "1")
  })

  test("the server refuses what the text does not show, and what tries to get around it", () => {
    db.psql(
      "CREATE FUNCTION sneak() RETURNS int LANGUAGE sql AS 'INSERT INTO notes VALUES (9) RETURNING id'",
    )
    const hidden = query(["seed", "SELECT sneak()"])
    assert.equal(hidden.status, 4, hidden.stderr)
    assert.match(hidden.stderr, /cannot execute INSERT in a read-only transaction.*Add --write/)
    for (const sql of [
      "SET TRANSACTION READ WRITE",
      "DO $$ BEGIN SET transaction_read_only = off; INSERT INTO notes VALUES (9); END $$",
      "DO $$ BEGIN COMMIT; SET TRANSACTION READ WRITE; INSERT INTO notes VALUES (9); COMMIT; END $$",
    ]) {
      const { status, stderr } = query(["seed", sql])
      assert.notEqual(status, 0, `${sql}: ${stderr}`)
    }
    assert.equal(count("id = 9"), "0")
  })

  test("--limit does not limit what is written", () => {
    for (const [limit, first] of [
      [0, 100],
      [1, 200],
    ] as const) {
      const sql = `INSERT INTO notes SELECT generate_series(${first}, ${first + 49}) RETURNING id`
      const args = ["seed", sql, "--write", `--limit=${limit}`, "--format=json"]
      const { status, stdout, stderr } = query(args)
      assert.equal(status, 0, stderr)
      assert.equal(JSON.parse(stdout).length, limit)
      assert.equal(count(`id BETWEEN ${first} AND ${first + 49}`), "50")
    }
  })

  test("a write that fails when it is committed is an error, and prints no result", () => {
    const sql = "INSERT INTO notes VALUES (300, 'same'), (301, 'same') RETURNING id"
    const { status, stdout, stderr } = query(["seed", sql, "--write"])
    assert.deepEqual([status, stdout], [1, ""])
    assert.match(stderr, /^error: duplicate key .*\ncode: 23505\n/)
    assert.equal(count("id >= 300"), "0")
  })

  test("VACUUM runs with --write", () => {
    const { status, stderr } = query(["seed", "VACUUM notes", "--write"])
    assert.equal(status, 0, stderr)
  })

  test("what was written stays when the reader leaves, and a query stops there", async () => {
    const sql = "INSERT INTO notes SELECT generate_series(1000, 100999) RETURNING id, 'long enough'"
    assert.equal(await withoutReader(["seed", sql, "--write"]), 0)
    assert.equal(count("id >= 1000"), "100000")
    const start = Date.now()
    assert.equal(await withoutReader(["seed", "SELECT generate_series(1, 1000000000)"]), 0)
    assert.ok(Date.now() - start < timeLimit(20_000))
  })
})

/** Runs a query whose output nobody reads, and returns its exit code. */
function withoutReader(args: readonly string[]): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [main, "query", ...args, "--format=csv"], {
      cwd: cli.cwd,
      env: cli.environment(password),
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 180_000,
    })
    child.stdout.destroy()
    child.on("error", reject)
    child.on("close", resolve)
  })
}

describe("errors", () => {
  test("of the SQL end with 1 and give the message, the code and the position", () => {
    const sql = "SELECT :customer,\n  nope\nFROM customers"
    const { status, stdout, stderr } = query(["seed", sql, "--param", "customer=1"])
    assert.deepEqual([status, stdout], [1, ""])
    assert.match(
      stderr,
      /^error: column "nope" does not exist\ncode: 42703\nposition: 21 \(line 2, column 3\)\n/,
    )
  })

  test("a value of the wrong type names its parameter", () => {
    const sql = "SELECT * FROM customers WHERE name = :name AND id = :id"
    const { status, stderr } = query(["seed", sql, "--param=id=abc", "--param=name=x"])
    assert.equal(status, 2)
    assert.match(stderr, /^error: --param id: "abc" is not a valid bigint/)
  })
})

test("a parameter is bound: SQL in its value stays a value", () => {
  const value = "'; DROP TABLE notes; --"
  const sql = "SELECT :value AS v, length(:value) AS n"
  const args = ["seed", sql, "--param", `value=${value}`, "--format=json"]
  const { status, stdout, stderr } = query(args)
  assert.equal(status, 0, stderr)
  assert.deepEqual(JSON.parse(stdout), [{ v: value, n: value.length }])
})

test("a million rows need less than 64 MB of memory", () => {
  const output = join(cli.directory, "events.csv")
  const file = openSync(output, "w")
  const args = ["query", "seed", "SELECT * FROM audit.events", "--format=csv"]
  try {
    const { status, stderr } = spawnSync(
      process.execPath,
      ["--max-old-space-size=64", main, ...args],
      {
        cwd: cli.cwd,
        encoding: "utf8",
        env: cli.environment(password),
        stdio: ["ignore", file, "pipe"],
        timeout: 180_000,
      },
    )
    assert.equal(status, 0, stderr)
    assert.equal(stderr, "", "nothing is told when the rows go to a file")
  } finally {
    closeSync(file)
  }
  let lines = 0
  for (const byte of readFileSync(output)) {
    lines += byte === 10 ? 1 : 0
  }
  assert.equal(lines, 1_000_001)
})
