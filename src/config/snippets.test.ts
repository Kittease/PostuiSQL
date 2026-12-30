import assert from "node:assert/strict"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, test } from "node:test"
import { patchSnippetHeader } from "./snippet-header.ts"
import {
  createSnippetStore,
  parseSnippet,
  type SnippetNode,
  type SnippetStore,
  snippetTree,
} from "./snippets.ts"

const onWindows = process.platform === "win32"
let root = ""
let store: SnippetStore

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "postuisql-"))
  store = createSnippetStore({ user: join(root, "user"), repository: join(root, "repo") })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Writes files below the temporary directory, such as `repo/queries/a.sql`. */
function write(files: Record<string, string | Uint8Array>): void {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), content)
  }
}
const content = (name: string) => readFileSync(join(root, name), "utf8")
const names = async () => (await store.list()).value.map(({ scope, name }) => `${scope}:${name}`)

/** Draws a tree with two spaces for each level. */
function draw(nodes: readonly SnippetNode[], indentation = ""): string[] {
  return nodes.flatMap((node) =>
    node.kind === "folder"
      ? [`${indentation}${node.name}/ (${node.path})`, ...draw(node.children, `${indentation}  `)]
      : [`${indentation}${node.name}${node.inBothScopes ? " *" : ""}`],
  )
}

describe("listing", () => {
  test("is empty when nothing was saved", async () => {
    assert.deepEqual(await store.list(), { value: [], problems: [] })
    const outside = createSnippetStore({ user: join(root, "user"), repository: undefined })
    assert.deepEqual(await outside.list(), { value: [], problems: [] })
  })

  test("reads the .sql files of both scopes, sorted, with their metadata", async () => {
    const text = "-- @title Orders\n-- @param since date\n-- @chart table\nSELECT 1\n"
    write({
      "repo/queries/orders.sql": text,
      "repo/queries/Alpha.sql": "",
      "repo/queries/sales/2026/may.sql": "",
      "repo/queries/README.md": "",
      "repo/queries/old.sql.bak": "",
      "repo/queries/.hidden.sql": "",
      "repo/queries/.git/x.sql": "",
      "repo/other.sql": "",
      "user/queries/orders.sql": "",
    })
    const { value, problems } = await store.list()
    assert.deepEqual(problems, [])
    assert.deepEqual(await names(), [
      "repo:Alpha",
      "repo:orders",
      "repo:sales/2026/may",
      "user:orders",
    ])
    assert.deepEqual(value[1], {
      scope: "repo",
      name: "orders",
      text,
      title: "Orders",
      description: null,
      params: [{ name: "since", type: "date", defaultValue: null }],
      chart: { type: "table", x: null, y: [], series: null },
    })
  })

  test("sub-folders are tree nodes, and a name in both scopes is marked", async () => {
    write({
      "repo/queries/b.sql": "",
      "repo/queries/A.sql": "",
      "repo/queries/sales.sql": "",
      "repo/queries/sales/may.sql": "",
      "repo/queries/sales/2026/june.sql": "",
      "repo/queries/Admin/locks.sql": "",
      "repo/queries/docs/README.md": "",
      "user/queries/sales/may.sql": "",
      "user/queries/may.sql": "",
    })
    const tree = snippetTree((await store.list()).value)
    assert.deepEqual(draw(tree.repo), [
      "Admin/ (Admin)",
      "  locks",
      "sales/ (sales)",
      "  2026/ (sales/2026)",
      "    june",
      "  may *",
      "A",
      "b",
      "sales",
    ])
    assert.deepEqual(draw(tree.user), ["sales/ (sales)", "  may *", "may"])
  })

  test("a wrong header line is reported with its line and does not hide the snippet", async () => {
    write({ "repo/queries/a.sql": "-- @title A\n-- @chart pie\nSELECT 1\n" })
    const { value, problems } = await store.list()
    assert.equal(value[0]?.title, "A")
    assert.equal(problems.length, 1)
    const { message, ...place } = problems[0] ?? { message: "" }
    const file = join(root, "repo/queries/a.sql")
    assert.deepEqual(place, { file, line: 2, key: "@chart" })
    assert.ok(message.startsWith(`${file}:2: pie is not a chart type.`), message)
  })

  test("a file that is not UTF-8 is reported instead of being damaged by a save", async () => {
    write({ "repo/queries/a.sql": new Uint8Array([0x2d, 0x2d, 0xe9]), "repo/queries/b.sql": "" })
    const { value, problems } = await store.list()
    assert.deepEqual(
      value.map(({ name }) => name),
      ["b"],
    )
    assert.match(problems[0]?.message ?? "", /a\.sql: it is not UTF-8 text/)
    assert.equal(problems[0]?.line, null)
  })

  test("links are followed, except one that leads back to a folder above", {
    skip: onWindows,
  }, async () => {
    write({ "shared/x.sql": "SELECT 1", "repo/queries/a.sql": "" })
    symlinkSync(join(root, "shared"), join(root, "repo/queries/shared"))
    symlinkSync(join(root, "repo/queries"), join(root, "repo/queries/loop"))
    symlinkSync(join(root, "nowhere"), join(root, "repo/queries/broken.sql"))
    const { value, problems } = await store.list()
    assert.deepEqual(
      value.map(({ name }) => name),
      ["a", "shared/x"],
    )
    assert.match(problems[0]?.message ?? "", /^Could not read .*broken\.sql: /)
  })
})

describe("saving", () => {
  test("creates the file and its folders in the chosen scope", async () => {
    await store.save(parseSnippet({ scope: "repo", name: "sales/may" }, "SELECT 1;\n"))
    await store.save(parseSnippet({ scope: "user", name: "scratch" }, "SELECT 2;\n"))
    assert.equal(content("repo/queries/sales/may.sql"), "SELECT 1;\n")
    assert.equal(content("user/queries/scratch.sql"), "SELECT 2;\n")
    if (!onWindows) {
      assert.equal(statSync(join(root, "user/queries/scratch.sql")).mode & 0o777, 0o600)
    }
  })

  test("a snippet that is read and saved is byte-identical", async () => {
    const texts = [
      "",
      "\ufeff--  @title  A \r\n\r\n-- @chart nope\r\nSELECT 'é😀'  ;\r\n\r\n",
      "-- @title A\n-- @title B\r\tSELECT 1\u0000",
    ]
    for (const text of texts) {
      write({ "repo/queries/a.sql": text })
      const bytes = readFileSync(join(root, "repo/queries/a.sql"))
      const { value } = await store.read({ scope: "repo", name: "a" })
      assert.ok(value)
      await store.save({ ...value, text: patchSnippetHeader(value.text, value) })
      assert.deepEqual(readFileSync(join(root, "repo/queries/a.sql")), bytes)
    }
  })

  test("a name cannot lead out of the directory or be one that is not listed", async () => {
    const refused = [
      "",
      "../profiles",
      "a/../../b",
      "/etc/a",
      "a//b",
      "a/",
      ".hidden",
      "a\\b",
      "a:b",
      "what?",
      "a\nb",
      " a",
      "a./b",
      "a.sql",
    ]
    for (const name of refused) {
      await assert.rejects(
        store.save(parseSnippet({ scope: "repo", name }, "x")),
        /cannot be a snippet name/,
      )
    }
    assert.deepEqual(readdirSync(root), [])
  })

  test("a file with a name that Windows refuses can still be changed", {
    skip: onWindows,
  }, async () => {
    write({ "repo/queries/what?.sql": "a" })
    await store.save(parseSnippet({ scope: "repo", name: "what?" }, "b"))
    assert.equal(content("repo/queries/what?.sql"), "b")
    await store.rename({ scope: "repo", name: "what?" }, "what")
    assert.deepEqual(await names(), ["repo:what"])
  })

  test("without a repository, only the user scope can be used", async () => {
    const outside = createSnippetStore({ user: join(root, "user"), repository: undefined })
    const ref = { scope: "repo", name: "a" } as const
    await assert.rejects(outside.save(parseSnippet(ref, "")), /no \.postuisql directory/)
    await assert.rejects(outside.rename(ref, "b"), /no \.postuisql directory/)
    await outside.remove(ref)
    assert.deepEqual(await outside.read(ref), { value: null, problems: [] })
    await outside.save(parseSnippet({ scope: "user", name: "a" }, ""))
    assert.ok(existsSync(join(root, "user/queries/a.sql")))
  })
})

describe("reading one", () => {
  test("returns what is on the disk now, or null", async () => {
    const ref = { scope: "repo", name: "a" } as const
    assert.deepEqual(await store.read(ref), { value: null, problems: [] })
    write({ "repo/queries/a.sql": "-- @title New\n-- @x\n", "repo/b.sql": "" })
    const { value, problems } = await store.read(ref)
    assert.equal(value?.title, "New")
    assert.equal(problems.length, 1)
    assert.equal((await store.read({ scope: "repo", name: "../b" })).value, null)
  })
})

describe("renaming and removing", () => {
  test("rename moves the file, to a new folder when asked", async () => {
    write({ "user/queries/a.sql": "SELECT 1" })
    await store.rename({ scope: "user", name: "a" }, "sales/b")
    assert.deepEqual(await names(), ["user:sales/b"])
    assert.equal(content("user/queries/sales/b.sql"), "SELECT 1")
  })

  test("rename refuses a taken name, a wrong name and a missing snippet", async () => {
    write({ "repo/queries/a.sql": "A", "repo/queries/b.sql": "B", "user/queries/c.sql": "C" })
    const a = { scope: "repo", name: "a" } as const
    await assert.rejects(store.rename(a, "b"), /The name b is already used/)
    await assert.rejects(store.rename(a, "../b"), /cannot be a snippet name/)
    await assert.rejects(store.rename({ ...a, name: "z" }, "y"), /no snippet z to rename/)
    await store.rename(a, "a")
    // The other scope does not count.
    await store.rename(a, "c")
    assert.deepEqual(await names(), ["repo:b", "repo:c", "user:c"])
    assert.equal(content("repo/queries/b.sql"), "B")
  })

  test("only the case of a name can be changed", async () => {
    write({ "repo/queries/orders.sql": "A" })
    await store.rename({ scope: "repo", name: "orders" }, "Orders")
    assert.deepEqual(readdirSync(join(root, "repo/queries")), ["Orders.sql"])
  })

  test("a name that differs by case never replaces another snippet", async (t) => {
    write({ "repo/queries/orders.sql": "A", "repo/queries/b.sql": "B" })
    if (!existsSync(join(root, "repo/queries/ORDERS.sql"))) {
      t.skip("the file system tells the two names apart")
      return
    }
    const other = { scope: "repo", name: "Orders" } as const
    await assert.rejects(store.save(parseSnippet(other, "x")), /The name orders is already used/)
    await assert.rejects(store.rename({ scope: "repo", name: "b" }, "Orders"), /already used/)
    await store.remove(other)
    assert.equal(content("repo/queries/orders.sql"), "A")
  })

  test("remove deletes one file, and does nothing when it is gone", async () => {
    write({ "repo/queries/a.sql": "", "user/queries/a.sql": "", "repo/b.sql": "" })
    await store.remove({ scope: "repo", name: "a" })
    await store.remove({ scope: "repo", name: "a" })
    await store.remove({ scope: "repo", name: "../b" })
    assert.deepEqual(await names(), ["user:a"])
    assert.ok(existsSync(join(root, "repo/b.sql")))
  })
})
