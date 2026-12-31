// What `npm run guard:tests` finds between two versions, on copies of our own files.
import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { treeOf } from "../scripts/guard-tests.ts"
import { compareTrees, judge, readApprovals, TestReader } from "../scripts/guard-units.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
const reader = new TestReader()
after(() => {
  reader.close()
  rmSync(directory, { recursive: true, force: true })
})

const tests = "src/ui/help.test.ts"
const snapshots = `${tests}.snapshot`
const keys = "docs/keys.md"

/** A copy of some of our files, with changes: a path and its new text, or null to remove it. */
function copy(name: string, changes: Readonly<Record<string, string | null>> = {}) {
  const top = join(directory, name)
  for (const path of [tests, snapshots, keys]) {
    cpSync(join(root, path), join(top, path))
  }
  mkdirSync(join(top, "test"), { recursive: true })
  for (const [path, text] of Object.entries(changes)) {
    if (text === null) {
      rmSync(join(top, path), { force: true })
    } else {
      mkdirSync(dirname(join(top, path)), { recursive: true })
      writeFileSync(join(top, path), text)
    }
  }
  return treeOf(top)
}

const read = (path: string) => readFileSync(join(root, path), "utf8")
const before = copy("before")
/** What is found in a copy with these changes. */
const findingsOf = (name: string, changes: Readonly<Record<string, string | null>>) =>
  compareTrees(before, copy(name, changes), reader)

test("nothing is found in a copy", () => {
  assert.deepEqual(findingsOf("same", {}), [])
})

describe("a snapshot", () => {
  const text = read(snapshots)

  test("that changed is found, by its name", () => {
    const [finding, ...others] = findingsOf("snapshot", {
      [snapshots]: text.replace("Profiles", "Databases"),
    })
    assert.match(finding?.name ?? "", /^src\/ui\/help\.test\.ts\.snapshot › .+ 1$/)
    assert.notEqual(finding?.now, "removed")
    assert.deepEqual(others, [])
  })

  test("that is gone is found, and a new one is not", () => {
    const added = `${text}\nexports[\`new 1\`] = \`\ntext\n\`;\n`
    assert.deepEqual(findingsOf("added-snapshot", { [snapshots]: added }), [])
    const gone = findingsOf("no-snapshots", { [snapshots]: null })
    assert.equal(gone.length, [...text.matchAll(/^exports\[/gm)].length)
    assert.ok(gone.every(({ now }) => now === "removed"))
  })
})

describe("a key", () => {
  const row = "| `Q` | `app.quit` |"
  const text = read(keys)

  test("that changed or is gone is found, by its action", () => {
    const line = text.split("\n").find((other) => other.includes("`app.quit`")) ?? ""
    assert.notEqual(line, "")
    const changed = findingsOf("key", { [keys]: text.replace(line, `${row} quit |`) })
    assert.deepEqual(
      changed.map(({ name }) => name),
      ["docs/keys.md › Everywhere › `app.quit`"],
    )
    assert.notEqual(changed[0]?.now, "removed")
    const [gone] = findingsOf("no-key", { [keys]: text.replace(`${line}\n`, "") })
    assert.equal(gone?.now, "removed")
  })

  test("that is new is not found", () => {
    const added = text.replace("| --- | --- | --- |\n", "$&| `Z` | `app.new` | something new |\n")
    assert.notEqual(added, text)
    assert.deepEqual(findingsOf("new-key", { [keys]: added }), [])
  })
})

describe("a test", () => {
  const file = "src/a.test.ts"
  const text = [
    'import { test } from "node:test"',
    "",
    "const limit = 3",
    "",
    'describe("the grid", () => {',
    "  for (const size of [80, 160]) {",
    '    test("scrolls", () => {',
    "      check(size, limit)",
    "    })",
    "  }",
    "",
    '  test("copies", () => {',
    "    check(`",
    "}) not the end `)",
    "  })",
    "})",
    "",
  ].join("\n")
  const old = copy("old-tests", { [file]: text })
  const found = (name: string, changes: Readonly<Record<string, string | null>>) =>
    compareTrees(old, copy(name, changes), reader).map(
      (finding) => `${finding.now === "removed" ? "removed" : "changed"} ${finding.name}`,
    )

  test("may be added, and its imports may change", () => {
    const more = `${text.replace("node:test", "./other.ts")}\ntest("more", () => {})\n`
    assert.deepEqual(found("more", { [file]: more }), [])
  })

  test("is found when it changes, is skipped or is gone", () => {
    const name = `${file} › the grid › copies`
    const skipped = text.replace('  test("copies"', '  test.skip("copies"')
    assert.deepEqual(found("skipped", { [file]: skipped }), [`changed ${name}`])
    const renamed = text.replace('"copies"', '"copy"')
    assert.deepEqual(found("renamed", { [file]: renamed }), [`removed ${name}`])
    const stopped = text
      .replace('  test("copies"', '  if (fast) {\n  test("copies"')
      .replace("  })\n})\n", "  })\n  }\n})\n")
    assert.deepEqual(found("stopped", { [file]: stopped }), [`removed ${name}`])
  })

  test("is found when what is around it changes", () => {
    const skipped = text.replace('"the grid", ', '"the grid", { skip: true }, ')
    assert.deepEqual(found("skipped-group", { [file]: skipped }), [`changed ${file} › the grid`])
    const helper = text.replace("limit = 3", "limit = 30")
    assert.deepEqual(found("helper", { [file]: helper }), [`changed ${file} › const limit`])
    const [fewer = "", ...others] = found("fewer", { [file]: text.replace("[80, 160]", "[80]") })
    assert.match(fewer, /^removed src\/a\.test\.ts › the grid › for \(const size of \[80, 160\]\)/)
    assert.deepEqual(others, [])
  })

  test("may move to another file, unchanged", () => {
    const place = "src/postgres/a.test.ts"
    assert.deepEqual(found("moved", { [file]: null, [place]: text }), [])
    const changed = text.replace("limit = 3", "limit = 30")
    assert.deepEqual(found("moved-changed", { [file]: null, [place]: changed }), [
      `changed ${file} › const limit`,
    ])
  })
})

describe("an approval", () => {
  const finding = { name: "a.test.ts › b", now: "0123456789ab" }

  test("is for one text, and is told when it no longer serves", () => {
    const approval = { ...finding, reason: "It was wrong." }
    assert.deepEqual(judge([finding], [approval]), { refused: [], unused: [] })
    const later = { ...finding, now: "removed" }
    assert.deepEqual(judge([later], [approval]), { refused: [later], unused: [approval] })
  })

  test("needs a reason", () => {
    const text = JSON.stringify({ approved: [{ ...finding, reason: " " }] })
    assert.throws(() => readApprovals(text), /"a\.test\.ts › b" has no reason/)
  })

  test("of the committed list has one", () => {
    assert.ok(readApprovals(read("test/guard/approved.json")).length >= 0)
  })
})
