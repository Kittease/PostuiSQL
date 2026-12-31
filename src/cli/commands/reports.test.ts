import assert from "node:assert/strict"
import { join } from "node:path"
import { describe, test } from "node:test"
import { computedField, createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { ConnectionError, PgError, type Report, type ReportBlock } from "../../core/index.ts"
import { CsvParser } from "../../io/csv.ts"
import { OutputClosed } from "../io.ts"
import { destinations, runInMemory, type TestProcess } from "../testing.ts"
import { commands } from "./index.ts"

const integer = 23
const textType = 25

function run(args: readonly string[], options: Partial<TestProcess> = {}) {
  return runInMemory(["reports", ...args], { commands, ...options })
}

function sqlBlock(title: string, sql: string): ReportBlock {
  return {
    title,
    source: { kind: "sql", sql },
    chart: { type: "table", x: null, y: [], series: null, decimals: null },
    row: 1,
    width: 1,
  }
}

function snippetBlock(title: string, name: string): ReportBlock {
  return {
    title,
    source: { kind: "snippet", name },
    chart: { type: "bar", x: "n", y: ["n"], series: null, decimals: 2 },
    row: 2,
    width: 3,
  }
}

function report(blocks: readonly ReportBlock[], params: Report["params"] = []): Report {
  return { scope: "repo", name: "r", title: "R", refreshSeconds: null, params, blocks }
}

/** Services with one report, whose server knows `select n` and fails on `nope`. */
function withReport(blocks: readonly ReportBlock[], params: Report["params"] = []): FakeServices {
  const services = createFakeServices()
  services.config.reports.items = [report(blocks, params)]
  services.shop.respond("select n", {
    fields: [computedField("n", integer), computedField("t", textType)],
    rows: [
      ["1", "a"],
      ["2", null],
    ],
  })
  services.shop.failOn(
    "nope",
    new PgError({
      severity: "ERROR",
      code: "42703",
      message: 'column "nope" does not exist',
      position: 8,
    }),
  )
  return services
}

const runR = ["run", "r", "--profile", "shop-local"]
const failing = [
  sqlBlock("One", "select n"),
  sqlBlock("", "select nope"),
  sqlBlock("3", "select n"),
]
/** What a block that runs `select nope` tells. */
const unknownColumn = 'column "nope" does not exist\ncode: 42703\nposition: 8 (line 1, column 8)'
const rows = [
  { n: 1, t: "a" },
  { n: 2, t: null },
]

describe("reports list and show", () => {
  test("list has the documented keys, and as many blocks as the file", async () => {
    const { status, stdout, stderr } = await run(["list", "--format=json"])
    assert.deepEqual([status, stderr], [0, ""])
    assert.deepEqual(JSON.parse(stdout), [
      {
        name: "sales-dashboard",
        scope: "repo",
        path: join("/work/shop/.postuisql", "reports", "sales-dashboard.toml"),
        title: "Sales dashboard",
        refresh_seconds: 60,
        parameters: [],
        block_count: 4,
      },
    ])
    const command = commands.find((each) => each.name === "reports list")
    assert.deepEqual(
      Object.keys(JSON.parse(stdout)[0]),
      command?.output?.map((key) => key.name),
    )
  })

  test("list takes the repository first", async () => {
    const services = createFakeServices()
    const shared = report([])
    services.config.reports.items = [{ ...shared, scope: "user", title: "Mine" }, shared]
    const { stdout } = await run(["list", "--format=csv"], { services })
    assert.match(stdout, /^name,.*\nr,repo,[^\n]*,R,,\[\],0\n$/)
    const shown = await run(["show", "r", "--format=json"], { services })
    assert.equal(JSON.parse(shown.stdout)[0].scope, "repo")
  })

  test("show gives what each block runs and how it is drawn", async () => {
    const services = withReport(
      [sqlBlock("", "select n"), snippetBlock("Two", "scratch")],
      [{ name: "since", value: "2026-01-01" }],
    )
    const { stdout } = await run(["show", "r", "--format=json"], { services })
    const [row] = JSON.parse(stdout)
    assert.deepEqual(row.parameters, [{ name: "since", value: "2026-01-01" }])
    const none = { series: null, decimals: null }
    assert.deepEqual(row.blocks, [
      {
        ...{ title: null, snippet: null, sql: "select n", type: "table", x: null, y: [] },
        ...{ ...none, row: 1, width: 1 },
      },
      {
        ...{ title: "Two", snippet: "scratch", sql: null, type: "bar", x: "n", y: ["n"] },
        ...{ series: null, decimals: 2, row: 2, width: 3 },
      },
    ])
    const table = await run(["show", "r"], { services })
    assert.match(table.stdout, /^r \(repo, .*\)\nR\n\nParameters:\n/)
    assert.match(table.stdout, /\nsince {2}2026-01-01\n\nBlocks:\n/)
    assert.match(table.stdout, /\n2 {6}Two {4}bar {4}x=n y=n {2}2 {4}3 {6}snippet scratch\n$/)
  })

  test("an unknown name ends with 2 and a suggestion", async () => {
    const { status, stderr } = await run(["show", "sales-dashbord"])
    assert.equal(status, 2)
    assert.match(stderr, /no usable report .* Did you mean "sales-dashboard"\? Run postuisql rep/)
  })
})

describe("reports run", () => {
  test("gives the rows of every block of the sample report", async () => {
    const services = createFakeServices()
    const args = ["run", "sales-dashboard", "--profile=shop-local", "--format=json"]
    const { status, stdout, stderr } = await run(args, { services })
    assert.equal(status, 0, stderr)
    const blocks = JSON.parse(stdout)
    assert.deepEqual(
      blocks.map((block: { title: string; snippet: string | null; error: null }) => [
        block.title,
        block.snippet,
        block.error,
      ]),
      [
        ["Revenue this month", null, null],
        ["Pending orders", "pending-orders", null],
        ["Revenue by month", "revenue-by-month", null],
        ["Orders per day", null, null],
      ],
    )
    for (const { title, rows: found } of blocks) {
      assert.ok(found.length > 0, title)
    }
    assert.equal(stderr, "")
    assert.equal(services.connections.opened.length, 1)
    assert.equal(services.connections.current, null, "the connection is left open")
  })

  test("marks a block that fails, runs the others and ends with 1", async () => {
    const services = withReport(failing)
    const { status, stdout, stderr } = await run([...runR, "--format=json"], { services })
    assert.equal(status, 1)
    const common = { snippet: null, type: "table" }
    assert.deepEqual(JSON.parse(stdout), [
      { block: 1, title: "One", ...common, rows, error: null },
      { block: 2, title: null, ...common, rows: [], error: unknownColumn },
      { block: 3, title: "3", ...common, rows, error: null },
    ])
    assert.equal(
      stderr,
      `Block 2: error: ${unknownColumn}\nerror: 1 of 3 blocks failed: Block 2.\n`,
    )
    assert.deepEqual(
      Object.keys(JSON.parse(stdout)[0]),
      commands
        .find((each) => each.name === "reports run")
        ?.output?.map((key) => key.name)
        .slice(0, 6),
    )
  })

  for (const { name, process, isSummarized } of destinations) {
    const told = isSummarized ? "the count and time of each block" : "only the errors"
    test(`to ${name}, tells ${told}`, async () => {
      for (const format of ["table", "json", "csv"]) {
        const args = [...runR, "--format", format]
        const worked = await run(args, {
          services: withReport([sqlBlock("One", "select n"), sqlBlock("", "select n")]),
          ...process,
        })
        assert.equal(worked.status, 0)
        const counts = "Block 1 (One): 2 rows in 0 ms\nBlock 2: 2 rows in 0 ms\n"
        assert.equal(worked.stderr, isSummarized ? counts : "")

        const failed = await run(args, {
          services: withReport([sqlBlock("One", "select n"), sqlBlock("", "select nope")]),
          ...process,
          env: { NO_COLOR: "1" },
        })
        assert.equal(failed.status, 1)
        const count = isSummarized ? "Block 1 (One): 2 rows in 0 ms\n" : ""
        assert.equal(
          failed.stderr,
          `${count}Block 2: error: ${unknownColumn}\nerror: 1 of 2 blocks failed: Block 2.\n`,
        )
      }
    })
  }

  test("prints a table per block", async () => {
    const { status, stdout } = await run(runR, { services: withReport(failing) })
    assert.equal(status, 1)
    const table = "n  t\n-  ----\n1  a\n2  NULL\n"
    assert.equal(
      stdout,
      `Block 1 (One):\n${table}\nBlock 2:\nerror: column "nope" does not exist\n\nBlock 3 (3):\n${table}`,
    )
  })

  test("prints a line per value in CSV", async () => {
    const { status, stdout } = await run([...runR, "--format=csv"], {
      services: withReport(failing),
    })
    assert.equal(status, 1)
    assert.deepEqual(new CsvParser().push(stdout), [
      ["block", "title", "row", "column", "value"],
      ["1", "One", "1", "n", "1"],
      ["1", "One", "1", "t", "a"],
      ["1", "One", "2", "n", "2"],
      ["1", "One", "2", "t", null],
      ["3", "3", "1", "n", "1"],
      ["3", "3", "1", "t", "a"],
      ["3", "3", "2", "n", "2"],
      ["3", "3", "2", "t", null],
    ])
  })

  test("an error after the first rows leaves valid JSON with those rows", async () => {
    const services = withReport(failing)
    services.shop.respond("select many", {
      fields: [computedField("n", integer)],
      rows: Array.from({ length: 100 }, (_, index) => [String(index)]),
    })
    services.config.reports.items = [
      report([sqlBlock("Many", "select many"), sqlBlock("After", "select n")]),
    ]
    const { connect } = services.connections
    services.connections.connect = async (...given) => {
      const connection = await connect.apply(services.connections, given)
      const { transaction } = connection
      connection.transaction = (use, options) =>
        transaction.call(
          connection,
          (inner) => {
            const { openPortal } = inner
            inner.openPortal = async (sql, ...rest) => {
              const portal = await openPortal.call(inner, sql, ...rest)
              const { fetch } = portal
              let pages = 0
              portal.fetch = async (...page) => {
                pages++
                if (pages === 2) {
                  throw new ConnectionError("lost", "The connection was lost.")
                }
                return fetch.apply(portal, page)
              }
              return portal
            }
            return use(inner)
          },
          options,
        ) as never
      return connection
    }
    const { status, stdout } = await run([...runR, "--format=json"], { services })
    assert.equal(status, 1)
    const [many, after] = JSON.parse(stdout)
    assert.deepEqual([many.rows.length, many.error], [10, "The connection was lost."])
    assert.deepEqual([after.rows, after.error], [rows, null])
  })

  test("a report without blocks is an empty list", async () => {
    const services = withReport([])
    assert.equal((await run([...runR, "--format=json"], { services })).stdout, "[]\n")
    assert.equal((await run(runR, { services })).stdout, "")
  })

  test("a block that writes, needs a value or has no snippet fails, and only this one", async () => {
    const services = withReport([
      sqlBlock("Write", "delete from orders"),
      sqlBlock("Value", "select :since"),
      snippetBlock("Snippet", "missing"),
      sqlBlock("Fine", "select n"),
    ])
    const { status, stdout } = await run([...runR, "--format=json"], { services })
    assert.equal(status, 1)
    const errors = JSON.parse(stdout).map((block: { error: string | null }) => block.error)
    assert.match(errors[0], /The statement writes, and a report can only read\./)
    assert.match(errors[1], /for :since\. Add since = "<value>" below \[params\] in the report\./)
    assert.match(errors[2], /There is no usable snippet "missing"/)
    assert.equal(errors[3], null)
  })

  test("a mistake in the command line prints nothing", async () => {
    const services = withReport(failing)
    for (const [args, message] of [
      [["run", "r"], /needs --profile/],
      [["run", "r", "--profile=shop-locl"], /Did you mean "shop-local"/],
      [["run", "q", "--profile=shop-local"], /no usable report "q"/],
    ] as const) {
      const { status, stdout, stderr } = await run(args, { services })
      assert.deepEqual([status, stdout], [2, ""])
      assert.match(stderr, message)
    }
    assert.deepEqual(services.connections.opened, [])
  })

  test("a reader that leaves stops the report without an error", async () => {
    const services = withReport(failing)
    const { status, stderr } = await run(runR, {
      services,
      write: async () => {
        throw new OutputClosed()
      },
    })
    assert.deepEqual([status, stderr], [0, ""])
    assert.equal(services.connections.current, null)
  })
})
