import assert from "node:assert/strict"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, test } from "node:test"
import type { Report, ReportBlock } from "../core/index.ts"
import { createReportStore, type ReportStore, reportRows } from "./reports.ts"

let root = ""
let store: ReportStore

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "postuisql-"))
  store = createReportStore({ user: join(root, "user"), repo: join(root, "repo") })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Writes files below the temporary directory, such as `repo/reports/a.toml`. */
function write(files: Record<string, string | Uint8Array>): void {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), content)
  }
}
const content = (name: string) => readFileSync(join(root, name), "utf8")
const names = async () => (await store.list()).value.map(({ scope, name }) => `${scope}:${name}`)

function block(title: string, row: number, width: number): ReportBlock {
  return {
    title,
    source: { kind: "sql", sql: "SELECT 1" },
    chart: { type: "table", x: null, y: [], series: null, decimals: null },
    row,
    width,
  }
}
const sales: Report = {
  scope: "repo",
  name: "sales",
  title: "Sales",
  refreshSeconds: 60,
  params: [{ name: "since", value: "2026-01-01" }],
  blocks: [block("B", 2, 1), block("A", 1, 2)],
}

describe("the report files", () => {
  test("nothing is listed when nothing was saved", async () => {
    assert.deepEqual(await store.list(), { value: [], problems: [] })
    const outside = createReportStore({ user: join(root, "user"), repo: undefined })
    assert.deepEqual(await outside.list(), { value: [], problems: [] })
    await assert.rejects(outside.save(sales), /no repository in the home/)
  })

  test("the .toml files of both scopes are listed, sorted, without sub-folders", async () => {
    write({
      "repo/reports/b.toml": "",
      "repo/reports/A.toml": "",
      "repo/reports/old/c.toml": "",
      "repo/reports/notes.md": "",
      "repo/reports/.hidden.toml": "",
      "user/reports/b.toml": 'title = "Mine"',
    })
    assert.deepEqual(await names(), ["repo:A", "repo:b", "user:b"])
    assert.equal((await store.list()).value[2]?.title, "Mine")
    assert.equal((await store.read({ scope: "repo", name: "old/c" })).value, null)
  })

  test("a file that cannot be read is reported and does not hide the others", async () => {
    write({
      "repo/reports/a.toml": 'title = "A"\n[[blocks]\n',
      "repo/reports/b.toml": new Uint8Array([0x23, 0xe9]),
      "repo/reports/c.toml": "",
    })
    const { value, problems } = await store.list()
    assert.deepEqual(
      value.map(({ name }) => name),
      ["c"],
    )
    assert.equal(problems[0]?.file, join(root, "repo/reports/a.toml"))
    assert.equal(problems[0]?.line, 2)
    assert.match(problems[0]?.message ?? "", /a\.toml:2:.* cannot be opened until this is correct/)
    assert.match(problems[1]?.message ?? "", /b\.toml: it is not UTF-8 text/)
    const read = await store.read({ scope: "repo", name: "a" })
    assert.deepEqual([read.value, read.problems], [null, problems.slice(0, 1)])
  })

  test("a snippet of either scope can be used, and a missing one is reported", async () => {
    const use = (name: string) => `[[blocks]]\nquery = "queries/${name}.sql"\ntype = "table"\n`
    write({
      "repo/queries/sales/may.sql": "SELECT 1",
      "user/queries/mine.sql": "SELECT 2",
      "repo/reports/a.toml": use("sales/may") + use("gone") + use("mine"),
    })
    for (const { value, problems } of [
      await store.list(),
      await store.read({ scope: "repo", name: "a" }),
    ]) {
      const report = Array.isArray(value) ? value[0] : value
      assert.equal(report?.blocks.length, 3)
      assert.deepEqual(
        problems.map(({ key }) => key),
        ["blocks[2].query"],
      )
    }
    write({ "repo/queries/gone.sql": "" })
    assert.deepEqual((await store.list()).problems, [])
  })

  test("a saved report reads the same, with its blocks in order", async () => {
    for (const scope of ["repo", "user"] as const) {
      await store.save({ ...sales, scope })
      const { value, problems } = await store.read({ scope, name: "sales" })
      assert.deepEqual(problems, [])
      assert.deepEqual(value, { ...sales, scope })
    }
    if (process.platform !== "win32") {
      assert.equal(statSync(join(root, "user/reports/sales.toml")).mode & 0o777, 0o600)
    }
  })

  test("saving again keeps the comments", async () => {
    await store.save(sales)
    const text = `# Ours\n${content("repo/reports/sales.toml")}`
    write({ "repo/reports/sales.toml": text })
    await store.save({ ...sales, title: "Money" })
    assert.equal(content("repo/reports/sales.toml"), text.replace('"Sales"', '"Money"'))
  })

  test("a changed file ends with one line break, and one that is not changed stays", async () => {
    for (const [end, lineBreak] of [
      ["", "\n"],
      ["\n", "\n"],
      ["\n\n\n", "\n"],
      ["\r\n\r\n", "\r\n"],
    ] as const) {
      const text = `title = "Sales" # ours${end}`
      write({ "repo/reports/ends.toml": text })
      const { value } = await store.read({ scope: "repo", name: "ends" })
      assert.ok(value)
      await store.save(value)
      assert.equal(content("repo/reports/ends.toml"), text)
      await store.save({ ...value, title: "Costs" })
      assert.equal(content("repo/reports/ends.toml"), `title = "Costs" # ours${lineBreak}`)
    }
  })

  test("a file that cannot be read is never replaced", async () => {
    write({ "repo/reports/sales.toml": "title = " })
    await assert.rejects(store.save(sales), /sales\.toml:1:.* Correct the file before you save/)
    assert.equal(content("repo/reports/sales.toml"), "title = ")
    write({ "repo/reports/sales.toml": new Uint8Array([0x23, 0xe9]) })
    await assert.rejects(store.save(sales), /it is not UTF-8 text/)
  })

  test("a name in a folder, or one that leads elsewhere, is refused", async () => {
    await assert.rejects(store.save({ ...sales, name: "a/b" }), /a report name\. .* in a folder/)
    await assert.rejects(store.save({ ...sales, name: "../b" }), /cannot be a report name/)
    await assert.rejects(store.save({ ...sales, name: "" }), /such as sales-dashboard/)
    await assert.rejects(store.save({ ...sales, name: "a.toml" }), /Leave out \.toml/)
    assert.deepEqual(readdirSync(root), [])
  })

  test("rename and remove", async () => {
    write({ "repo/reports/a.toml": "# A", "repo/reports/b.toml": "", "repo/reports/x/c.toml": "" })
    await assert.rejects(store.rename({ scope: "repo", name: "a" }, "b"), /b is already used/)
    await assert.rejects(store.rename({ scope: "repo", name: "z" }, "y"), /no report z to rename/)
    await store.rename({ scope: "repo", name: "a" }, "c")
    assert.equal(content("repo/reports/c.toml"), "# A")
    await store.remove({ scope: "repo", name: "b" })
    await store.remove({ scope: "repo", name: "x/c" })
    assert.deepEqual(await names(), ["repo:c"])
    assert.ok(existsSync(join(root, "repo/reports/x/c.toml")))
  })
})

describe("the rows of a report", () => {
  const draw = (blocks: ReportBlock[], width: number) =>
    reportRows(blocks, width).map((row) => row.map((cell) => `${cell.block.title}${cell.width}`))

  test("follow the row numbers, and the order of the file inside a row", () => {
    const blocks = [block("a", 7, 1), block("b", 1, 1), block("c", 7, 3), block("d", 1, 2)]
    assert.deepEqual(draw(blocks, 120), [
      ["b40", "d80"],
      ["a30", "c90"],
    ])
    assert.deepEqual(draw([], 80), [])
  })

  test("share the cells that do not divide", () => {
    const three = [block("a", 1, 1), block("b", 1, 1), block("c", 1, 1)]
    assert.deepEqual(draw(three, 80), [["a27", "b26", "c27"]])
    assert.deepEqual(draw(three, 2), [["a0", "b1", "c1"]])
    assert.deepEqual(draw([block("a", 1, 1), block("b", 1, 1000)], 80), [["a1", "b79"]])
    assert.deepEqual(draw([block("a", 1, 1000), block("b", 1, 1)], 80), [["a79", "b1"]])
  })

  test("always fill the width, and give each block a cell when there are enough", () => {
    for (let width = 0; width <= 160; width += 1) {
      for (const widths of [[1], [1, 2], [3, 1, 1], [1, 50, 1, 1], [9, 1, 1, 9, 2, 5]]) {
        const row = reportRows(
          widths.map((share) => block("", 1, share)),
          width,
        )[0]
        const cells = row?.map((cell) => cell.width) ?? []
        assert.equal(
          cells.reduce((sum, cell) => sum + cell, 0),
          width,
        )
        assert.ok(cells.every((cell) => cell >= (width >= widths.length ? 1 : 0)))
      }
    }
  })
})
