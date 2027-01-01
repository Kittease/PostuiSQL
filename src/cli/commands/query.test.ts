import assert from "node:assert/strict"
import { resolve } from "node:path"
import { describe, test } from "node:test"
import { computedField, createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { type Notice, PgError, type PgErrorFields } from "../../core/index.ts"
import { OutputClosed } from "../io.ts"
import { destinations, runInMemory, type TestProcess } from "../testing.ts"
import { commands } from "./index.ts"

const integer = 23

function run(args: readonly string[], options: Partial<TestProcess> = {}) {
  return runInMemory(["query", ...args], { commands, ...options })
}

/** What was sent to the server. */
function sent({ connections }: FakeServices): readonly string[] {
  return connections.opened.flatMap((connection) => connection.statements)
}

function serverError(fields: Partial<PgErrorFields>): PgError {
  return new PgError({ severity: "ERROR", code: "XX000", message: "No.", ...fields })
}

/** Services whose server answers `sql` with numbers from 1. */
function counting(sql: string, count: number): FakeServices {
  const services = createFakeServices()
  const rows = Array.from({ length: count }, (_, index) => [String(index + 1)])
  services.shop.respond(sql, { fields: [computedField("n", integer)], rows })
  return services
}

describe("what is printed", () => {
  test("JSON has the types of the columns, and stdout has nothing else", async () => {
    const services = counting("select 1 as n", 1)
    const result = await run(["shop-local", "select 1 as n", "--format", "json"], { services })
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, '[{"n":1}]\n', ""])
    assert.equal(services.connections.current, null, "the connection is left open")
  })

  test("a table and CSV", async () => {
    const services = counting("select n", 2)
    assert.equal((await run(["shop-local", "select n"], { services })).stdout, "n\n-\n1\n2\n")
    const csv = await run(["shop-local", "select n", "--format=csv"], { services })
    assert.equal(csv.stdout, "n\n1\n2\n")
  })

  test("arrays of the types of the database are JSON arrays", async () => {
    const services = createFakeServices()
    const types = [
      { kind: "enum", oid: 9001, name: "mood", arrayOid: 9002, labels: ["ok"] },
      { kind: "domain", oid: 9003, name: "score", arrayOid: 9004, baseOid: 9005 },
      { kind: "domain", oid: 9005, name: "whole", arrayOid: 0, baseOid: integer },
      { kind: "other", oid: 603, name: "box", arrayOid: 1020, delimiter: ";" },
    ] as const
    services.shop.respond("select lists", {
      fields: [computedField("a", 9002), computedField("b", 9004), computedField("c", 1020)],
      rows: [["{ok,NULL}", "{1,2}", "{(1,1),(0,0)}"]],
    })
    const { connect } = services.connections
    services.connections.connect = async (...given) => {
      const connection = await connect.apply(services.connections, given)
      Object.defineProperty(connection, "types", { value: types })
      return connection
    }
    const { stdout } = await run(["shop-local", "select lists", "--format=json"], { services })
    assert.deepEqual(JSON.parse(stdout), [{ a: ["ok", null], b: [1, 2], c: "{(1,1),(0,0)}" }])
  })

  test("a statement without rows prints an empty list as JSON, and nothing otherwise", async () => {
    const services = createFakeServices()
    services.shop.respond("update orders set total = 0", { command: "UPDATE 64" })
    services.shop.respond("insert into orders default values", { command: "INSERT 0 1" })
    services.shop.respond("create table t ()", { command: "CREATE TABLE" })
    for (const [sql, format, stdout, stderr] of [
      ["update orders set total = 0", "json", "[]\n", "UPDATE: 64 rows in 0 ms\n"],
      ["insert into orders default values", "csv", "", "INSERT: 1 row in 0 ms\n"],
      ["create table t ()", "table", "", "CREATE TABLE in 0 ms\n"],
    ] as const) {
      const result = await run(["shop-local", sql, "--write", "--format", format], {
        services,
        terminal: 80,
      })
      assert.deepEqual([result.status, result.stdout, result.stderr], [0, stdout, stderr])
    }
  })

  test("notices go to stderr, without driving the terminal", async () => {
    const services = createFakeServices()
    const notice: Notice = {
      severity: "WARNING",
      code: "01000",
      message: "careful\x1b[31m",
      detail: "Some detail.",
      hint: null,
    }
    services.shop.respond("do 'x'", { command: "DO", notices: [notice] })
    const { status, stdout, stderr } = await run(["shop-local", "do 'x'"], { services })
    assert.deepEqual([status, stdout], [0, ""])
    assert.equal(stderr, "warning: careful\\x1b[31m\ndetail: Some detail.\n")
  })

  test("rows are written before the next ones are read", async () => {
    const services = counting("select n", 60_000)
    let written = 0
    await run(["shop-local", "select n", "--format=csv"], {
      services,
      write: async (text) => {
        written += text.length
        if (written < 100_000) {
          // The connection is not free as long as rows are left on the server.
          assert.equal(services.connections.current?.transactionState, "in-transaction")
          assert.ok(!sent(services).includes("COMMIT"))
        }
      },
    })
    assert.ok(written > 300_000)
  })
})

describe("the count of rows and the time", () => {
  for (const { name, process, isSummarized } of destinations) {
    test(`to ${name}`, async () => {
      for (const format of ["table", "json", "csv"]) {
        const args = ["shop-local", "select n", "--format", format]
        const all = await run(args, { services: counting("select n", 100), ...process })
        assert.equal(all.status, 0)
        assert.match(all.stdout, /\b100\b/, "a row is missing without --limit")
        assert.equal(all.stderr, isSummarized ? "100 rows in 0 ms\n" : "")

        const services = counting("select n", 100)
        const cut = await run([...args, "--limit=3"], { services, ...process })
        assert.equal(cut.status, 0)
        assert.doesNotMatch(cut.stdout, /\b4\b/)
        const line = "3 rows (stopped by --limit, there may be more) in 0 ms\n"
        assert.equal(cut.stderr, isSummarized ? line : "")

        services.shop.failOn("nope", serverError({ code: "42703", message: "No nope." }))
        const failed = await run(["shop-local", "select nope", "--format", format], {
          services,
          ...process,
          env: { NO_COLOR: "1" },
        })
        assert.deepEqual([failed.status, failed.stdout], [1, ""])
        assert.equal(failed.stderr, "error: No nope.\ncode: 42703\n")
      }
    })

    test(`to ${name}, with --summary`, async () => {
      const services = createFakeServices()
      services.shop.respond("delete from orders", { command: "DELETE 64" })
      const args = ["shop-local", "delete from orders", "--write", "--summary"]
      const { status, stdout, stderr } = await run(args, { services, ...process })
      assert.deepEqual([status, stdout, stderr], [0, "", "DELETE: 64 rows in 0 ms\n"])
    })
  }
})

describe("--limit", () => {
  for (const [limit, printed, isCut] of [
    [0, 0, true],
    [1, 1, true],
    [75, 75, true],
    [99, 99, true],
    [500, 100, false],
  ] as const) {
    test(`${limit} of 100 rows`, async () => {
      const services = counting("select n", 100)
      const args = ["shop-local", "select n", "--format=json", `--limit=${limit}`, "--summary"]
      const { status, stdout, stderr } = await run(args, { services })
      assert.equal(status, 0)
      assert.equal(JSON.parse(stdout).length, printed)
      assert.equal(stderr.includes("stopped by --limit"), isCut, stderr)
    })
  }

  test("the engine is told how many rows are read, with one more to see if there are others", async () => {
    for (const [args, maxRows] of [
      [["--limit=75"], 76],
      [[], null],
    ] as const) {
      const services = counting("select n", 100)
      await run(["shop-local", "select n", ...args], { services })
      const limits = services.connections.opened.flatMap(({ portalLimits }) => portalLimits)
      assert.deepEqual(limits, [maxRows])
    }
  })
})

describe("writing", () => {
  const wipe = "delete from orders"

  test("a query runs in a read-only transaction", async () => {
    const services = counting("select n", 1)
    await run(["shop-local", "select n"], { services })
    assert.deepEqual(sent(services), ["BEGIN READ ONLY", "select n", "COMMIT"])
  })

  test("a statement that writes is refused before it is sent, and names the flag", async () => {
    const services = createFakeServices()
    for (const sql of [wipe, "with d as (delete from orders returning *) select * from d"]) {
      const { status, stdout, stderr } = await run(["shop-local", sql], { services })
      assert.deepEqual([status, stdout], [4, ""])
      assert.match(stderr, /The statement writes, .* Add --write to run it\./)
    }
    assert.deepEqual(services.connections.opened, [])
  })

  test("so is one that only the server knows to write", async () => {
    const services = createFakeServices()
    const message = "cannot execute nextval() in a read-only transaction"
    services.shop.failOn("nextval", serverError({ code: "25006", message }))
    const { status, stderr } = await run(["shop-local", "select nextval('s')"], { services })
    assert.equal(status, 4)
    assert.match(stderr, /cannot execute nextval\(\) .* Add --write to run it\./)
  })

  test("--write runs it, outside of a transaction of ours", async () => {
    const services = createFakeServices()
    services.shop.respond(wipe, { command: "DELETE 64" })
    const { status, stderr } = await run(["shop-local", wipe, "--write"], { services })
    assert.deepEqual([status, stderr], [0, ""])
    assert.deepEqual(sent(services), [wipe])
  })

  test("a read-only profile refuses --write, and does not suggest it", async () => {
    const services = createFakeServices()
    const written = await run(["shop-prod", "select 1", "--write"], { services })
    assert.equal(written.status, 4)
    assert.match(written.stderr, /"shop-prod" is read-only, so --write is refused/)
    const refused = await run(["shop-prod", wipe], { services })
    assert.equal(refused.status, 4)
    assert.match(refused.stderr, /the profile "shop-prod" is read-only/)
    assert.doesNotMatch(refused.stderr, /--write/)
    assert.deepEqual(services.connections.opened, [])
  })

  test("a reader that leaves ends the command without an error", async () => {
    const services = counting("select n", 60_000)
    const { status, stderr } = await run(["shop-local", "select n", "--format=csv"], {
      services,
      write: async () => {
        throw new OutputClosed()
      },
    })
    assert.deepEqual([status, stderr], [0, ""])
    assert.equal(services.connections.current, null)
  })
})

describe("parameters", () => {
  test("are bound, and never part of the SQL", async () => {
    const services = createFakeServices()
    const value = "x' OR 'a'='a"
    const sql = "select id from customers where name = :name"
    const { status, stdout } = await run(
      ["shop-local", sql, "--param", `name=${value}`, "--format=json"],
      { services },
    )
    assert.deepEqual([status, stdout], [0, "[]\n"])
    assert.equal(sent(services)[1], "select id from customers where name = $1")
  })

  test("go to their name, whatever the order, and may contain an equals sign", async () => {
    const services = createFakeServices()
    let values: readonly (string | null)[] = []
    const { connect } = services.connections
    services.connections.connect = async (...given) => {
      const connection = await connect.apply(services.connections, given)
      const { openPortal } = connection
      connection.openPortal = async (_sql, params, options) => {
        values = params
        return openPortal.call(connection, "select 1", [], options)
      }
      return connection
    }
    const args = ["shop-local", "select :b, :a, :b", "--write", "--param=a=1=2", "--param=b="]
    assert.equal((await run(args, { services })).status, 0)
    assert.deepEqual(values, ["", "1=2"])
  })
})

describe("the SQL", () => {
  test("comes from a file, or from stdin", async () => {
    const services = counting("select n", 1)
    services.files.contents.set(resolve("n.sql"), "-- Numbers\nselect n;\n")
    for (const [args, stdin] of [
      [["--file", "n.sql"]],
      [["-"], "select n"],
      [["--file", "-"], "select n"],
    ] as [string[], string?][]) {
      const { status, stdout, stderr } = await run(["shop-local", ...args, "--format=csv"], {
        services,
        ...(stdin === undefined ? {} : { stdin }),
      })
      assert.deepEqual([status, stdout], [0, "n\n1\n"], stderr)
    }
  })

  const cases: [name: string, status: number, args: string[], message: RegExp][] = [
    ["is missing", 2, [], /There is no SQL to run/],
    ["is empty", 2, ["-"], /The SQL is empty/],
    ["is given twice", 2, ["select 1", "--file", "a.sql"], /not both/],
    ["is in a file that does not exist", 2, ["--file", "a.sql"], /There is no file a\.sql/],
    ["has several statements", 2, ["select 1; select 2"], /has 2 statements, and only one/],
    ["is a transaction command", 4, ["begin"], /Transaction commands are refused/],
    ["needs a value", 2, ["select :id, :to"], /for :id, :to\. Add --param id=<value>/],
    ["has a numbered parameter", 2, ["select $1"], /parameter \$1, .* Write it as :name/],
    ["lacks a parameter", 2, ["select :since", "--param=sinec=1"], /:sinec\. Did you mean "since"/],
    ["has a value twice", 2, ["select :a", "--param=a=1", "--param=a=2"], /given twice/],
    ["has a value without a name", 2, ["select :a", "--param", "a"], /as name=value, not "a"/],
  ]
  for (const [name, status, args, message] of cases) {
    test(`${name}: exit ${status}, without connecting`, async () => {
      const services = createFakeServices()
      const result = await run(["shop-local", ...args], { services })
      assert.deepEqual([result.status, result.stdout], [status, ""])
      assert.match(result.stderr, message)
      assert.deepEqual(services.connections.opened, [])
    })
  }
})

describe("an error of the server", () => {
  test("gives its message, code and position in the SQL as it was written", async () => {
    const services = createFakeServices()
    const sql = "select :customer,\n  '🐘', nope"
    // In what is sent, `:customer` is `$1`.
    const position = "select $1,\n  '🐘', nope".indexOf("nope")
    services.shop.failOn(
      "nope",
      serverError({
        code: "42703",
        message: 'column "nope" does not exist',
        position,
        hint: "Hm.",
      }),
    )
    const { status, stdout, stderr } = await run(["shop-local", sql, "--param=customer=1"], {
      services,
    })
    assert.deepEqual([status, stdout], [1, ""])
    assert.equal(
      stderr,
      'error: column "nope" does not exist\ncode: 42703\nposition: 26 (line 2, column 8)\nhint: Hm.\n',
    )
  })

  test("of class 28 is not taken for a login that failed", async () => {
    const services = createFakeServices()
    services.shop.failOn("select", serverError({ code: "28000" }))
    assert.equal((await run(["shop-local", "select 1"], { services })).status, 1)
  })
})
