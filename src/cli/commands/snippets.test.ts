import assert from "node:assert/strict"
import { join } from "node:path"
import { describe, test } from "node:test"
import { parseSnippet, snippetFiles } from "../../config/snippets.ts"
import { computedField, createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { type ConfigProblem, PgError, type Scope, type Snippet } from "../../core/index.ts"
import { destinations, runInMemory, type TestProcess } from "../testing.ts"
import { commands } from "./index.ts"

const text = 25

function run(
  args: readonly string[],
  services: FakeServices = createFakeServices(),
  process: Partial<TestProcess> = {},
) {
  return runInMemory(["snippets", ...args], { commands, services, ...process })
}

function fileOf(scope: Scope, name: string): string {
  const directory = scope === "repo" ? "/work/shop/.postuisql" : "/home/ada/.postuisql"
  return join(directory, snippetFiles.folder, `${name}.sql`)
}

/** Services with these snippets, whose server echoes `select :since`. */
function withSnippets(...snippets: Snippet[]): FakeServices {
  const services = createFakeServices()
  services.config.snippets.items = snippets
  return services
}

const since = parseSnippet(
  { scope: "repo", name: "sales/since" },
  '-- @title Since\n-- @param since date = 2026-01-01\n-- @param unused = 1\n-- @param to\n-- @chart bar x=month y=revenue,"Total, net"\nselect :since',
)

function problem(scope: Scope, name: string): ConfigProblem {
  const file = fileOf(scope, name)
  return { file, line: 1, key: "@chart", message: `${file}:1: Something is wrong.` }
}

describe("snippets list", () => {
  test("gives the scope, path, title, parameters and chart line", async () => {
    const { status, stdout, stderr } = await run(["list", "--format=json"], withSnippets(since))
    assert.deepEqual([status, stderr], [0, ""])
    assert.deepEqual(JSON.parse(stdout), [
      {
        name: "sales/since",
        scope: "repo",
        path: fileOf("repo", "sales/since"),
        title: "Since",
        description: null,
        parameters: [
          { name: "since", type: "date", default: "2026-01-01" },
          { name: "unused", type: null, default: "1" },
          { name: "to", type: null, default: null },
        ],
        chart: 'bar x=month y=revenue,"Total, net"',
      },
    ])
  })

  test("has the documented keys", async () => {
    const { stdout } = await run(["list", "--format=json"])
    const command = commands.find((each) => each.name === "snippets list")
    assert.deepEqual(
      Object.keys(JSON.parse(stdout)[0]),
      command?.output?.map((key) => key.name),
    )
  })

  test("writes the parameters as text in a table", async () => {
    const { stdout } = await run(["list"], withSnippets(since))
    assert.match(stdout, /since date = 2026-01-01, unused = 1, to {2}/)
  })

  test("leaves out the copy of the user when the repository has the same name", async () => {
    const mine = parseSnippet({ scope: "user", name: "sales/since" }, "select 2")
    const { stdout } = await run(["list", "--format=json"], withSnippets(mine, since))
    assert.deepEqual(
      JSON.parse(stdout).map((row: { scope: string }) => row.scope),
      ["repo"],
    )
  })

  test("reports what is wrong in the files on stderr", async () => {
    const services = withSnippets(since)
    services.config.snippets.problems = [problem("user", "other")]
    const { status, stderr } = await run(["list"], services)
    assert.equal(status, 0)
    assert.match(stderr, /^warning: .*Something is wrong\.\n$/)
  })
})

describe("snippets show", () => {
  test("gives the whole file", async () => {
    const services = withSnippets(since)
    const json = await run(["show", "sales/since", "--format=json"], services)
    const [row] = JSON.parse(json.stdout)
    assert.equal(row.sql, since.text)
    assert.equal(row.title, "Since")
    const table = await run(["show", "sales/since"], services)
    const heading = `sales/since (repo, ${fileOf("repo", "sales/since")})`
    assert.equal(table.stdout, `${heading}\n\n${since.text}\n`)
  })

  test("takes the repository first, whatever the order", async () => {
    const mine = parseSnippet({ scope: "user", name: "sales/since" }, "select 2")
    const { stdout } = await run(
      ["show", "sales/since", "--format=json"],
      withSnippets(mine, since),
    )
    assert.equal(JSON.parse(stdout)[0].scope, "repo")
  })

  test("does not let the text drive the terminal", async () => {
    const wild = parseSnippet({ scope: "repo", name: "wild" }, "select\t'\x1b[31m'\r\n")
    const { stdout } = await run(["show", "wild"], withSnippets(wild))
    assert.match(stdout, /\n\nselect\t'\\x1b\[31m'\n$/)
  })

  test("an unknown name ends with 2 and a suggestion", async () => {
    const { status, stdout, stderr } = await run(["show", "scrach"])
    assert.deepEqual([status, stdout], [2, ""])
    assert.match(stderr, /no usable snippet "scrach"\. Did you mean "scratch"\? Run postuisql snip/)
    const none = await run(["show", "scratch"], withSnippets())
    assert.equal(none.status, 2)
    assert.match(none.stderr, /nor any other\. They are the \.sql files of \.postuisql\/queries/)
  })

  test("only tells what is wrong in the file it shows, or everything when it finds none", async () => {
    const services = withSnippets(since)
    services.config.snippets.problems = [problem("user", "sales/since"), problem("repo", "other")]
    const found = await run(["show", "sales/since"], services)
    assert.equal(found.stderr.match(/warning/g)?.length, 1)
    const missing = await run(["show", "other"], services)
    assert.equal(missing.stderr.match(/warning/g)?.length, 2)
  })
})

describe("snippets run", () => {
  /** Services that keep the values bound by each statement. */
  function recording(snippet: Snippet) {
    const services = withSnippets(snippet)
    const bound: (readonly (string | null)[])[] = []
    const { connect } = services.connections
    services.connections.connect = async (...given) => {
      const connection = await connect.apply(services.connections, given)
      const { transaction } = connection
      connection.transaction = (use, options) =>
        transaction.call(
          connection,
          (inner) => {
            const { openPortal } = inner
            inner.openPortal = async (_sql, params, portalOptions) => {
              bound.push(params)
              return openPortal.call(inner, "select 1", [], portalOptions)
            }
            return use(inner)
          },
          options,
        ) as never
      return connection
    }
    services.shop.respond("select 1", { fields: [computedField("n", text)], rows: [["1"]] })
    return { services, bound }
  }

  test("binds the defaults of the file, and what --param gives before them", async () => {
    const { services, bound } = recording(since)
    const args = ["run", "sales/since", "--profile", "shop-local", "--format=json"]
    const first = await run(args, services)
    assert.deepEqual([first.status, first.stdout], [0, '[{"n":"1"}]\n'], first.stderr)
    await run([...args, "--param", "since=2020-02-02"], services)
    assert.deepEqual(bound, [["2026-01-01"], ["2020-02-02"]])
  })

  for (const { name, process, isSummarized } of destinations) {
    test(`to ${name}, ${isSummarized ? "tells" : "does not tell"} the count and the time`, async () => {
      for (const format of ["table", "json", "csv"]) {
        const args = ["run", "sales/since", "--profile=shop-local", "--format", format]
        const { services } = recording(since)
        const worked = await run(args, services, process)
        assert.equal(worked.status, 0)
        assert.match(worked.stdout, /1/)
        assert.equal(worked.stderr, isSummarized ? "1 row in 0 ms\n" : "")

        const fields = { severity: "ERROR", code: "XX000", message: "It broke." }
        services.shop.failOn("select 1", new PgError(fields))
        const failed = await run(args, services, { ...process, env: { NO_COLOR: "1" } })
        assert.deepEqual([failed.status, failed.stdout], [1, ""])
        assert.equal(failed.stderr, "error: It broke.\ncode: XX000\n")
      }
    })
  }

  test("a parameter without a value ends with 2, without connecting", async () => {
    const services = withSnippets(
      parseSnippet({ scope: "repo", name: "q" }, "-- @param to date\nselect :to"),
    )
    const { status, stderr } = await run(["run", "q", "--profile=shop-local"], services)
    assert.equal(status, 2)
    assert.match(stderr, /needs a value for :to\. Add --param to=<value>\./)
    assert.deepEqual(services.connections.opened, [])
  })

  test("a file that starts with a byte order mark runs", async () => {
    const services = withSnippets(
      parseSnippet({ scope: "repo", name: "q" }, "\uFEFFselect id from customers"),
    )
    await run(["run", "q", "--profile=shop-local"], services)
    assert.equal(services.connections.opened[0]?.statements[1], "select id from customers")
  })

  test("a snippet that writes ends with 4, and says how to run it", async () => {
    const services = withSnippets(
      parseSnippet({ scope: "repo", name: "wipe" }, "delete from orders"),
    )
    const { status, stderr } = await run(["run", "wipe", "--profile=shop-local"], services)
    assert.equal(status, 4)
    assert.match(stderr, /snippets run can only read.* postuisql query <profile> --write --file/)
    assert.deepEqual(services.connections.opened, [])
  })

  test("needs --profile", async () => {
    const { status, stderr } = await run(["run", "scratch"])
    assert.equal(status, 2)
    assert.match(stderr, /"snippets run" needs --profile <name>/)
  })
})
