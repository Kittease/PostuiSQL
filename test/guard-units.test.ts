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

  test("is found when an import gives its name to something else", () => {
    const imports =
      'import { check, refuse } from "./check.ts"\nimport { is } from "node:a/strict"\n'
    const first = copy("old-imports", { [file]: `${imports}${text}` })
    const changed = (name: string, lines: string) =>
      compareTrees(first, copy(name, { [file]: `${lines}${text}` }), reader).map(
        (finding) => finding.name,
      )
    assert.deepEqual(changed("import-path", imports.replace("./", "../../b/")), [])
    assert.deepEqual(changed("import-alias", imports.replace("check,", "accept as check,")), [
      `${file} › import check`,
    ])
    assert.deepEqual(changed("import-package", imports.replace("/strict", "")), [
      `${file} › import is`,
    ])
    const own = `${imports.replace("check, ", "")}const check = () => {}\n`
    assert.deepEqual(changed("import-own", own), [`${file} › import check`])
  })
})

describe("a file of tests that moves", () => {
  const file = "src/db/a.test.ts"
  const place = "src/engines/postgresql/a.test.ts"
  const text = [
    'import { test } from "node:test"',
    'import { read } from "../core/read.ts"',
    "",
    "const limit = 3",
    'const plans = new URL("../../test/plans/", import.meta.url)',
    "",
    'test("reads", (t) => {',
    "  t.assert.snapshot(read(plans, limit))",
    "})",
    "",
  ].join("\n")
  const screen = "exports[`reads 1`] = `\none row\n`;\n"
  /** The same file, with the paths of its new place. */
  const moved = text.replace("../core/", "../../core/").replace("../../test/", "../../../test/")
  const second = "src/db/b.test.ts"
  const secondPlace = "src/engines/postgresql/b.test.ts"
  const secondText = text.replace('"reads"', '"writes"')
  const gone = { [file]: null, [`${file}.snapshot`]: null, [second]: null }
  const placed = {
    [place]: moved,
    [`${place}.snapshot`]: screen,
    [secondPlace]: moved.replace('"reads"', '"writes"'),
  }
  const old = copy("old-place", {
    [file]: text,
    [`${file}.snapshot`]: screen,
    [second]: secondText,
  })
  const found = (name: string, changes: Readonly<Record<string, string | null>>) =>
    compareTrees(old, copy(name, { ...gone, ...placed, ...changes }), reader).map(
      (finding) => `${finding.now === "removed" ? "removed" : "changed"} ${finding.name}`,
    )

  test("is followed with its snapshot and its new import paths", () => {
    assert.deepEqual(found("place", {}), [])
    const renamed = "src/engines/postgresql/rows.test.ts"
    const changes = {
      [place]: null,
      [`${place}.snapshot`]: null,
      [renamed]: moved,
      [`${renamed}.snapshot`]: screen,
    }
    assert.deepEqual(found("place-renamed", changes), [])
  })

  test("is found when an assertion or the name of a test changes", () => {
    const weaker = moved.replace("read(plans, limit)", "read(plans, 1)")
    assert.deepEqual(found("place-assertion", { [place]: weaker }), [`changed ${file} › reads`])
    const renamed = moved.replace('"reads"', '"reads rows"')
    assert.deepEqual(found("place-name", { [place]: renamed }), [`removed ${file} › reads`])
  })

  test("is found when its snapshot changes, stays behind or is gone", () => {
    const snapshot = `${place}.snapshot`
    const name = `${file}.snapshot › reads 1`
    const other = screen.replace("one row", "no row")
    assert.deepEqual(found("place-screen", { [snapshot]: other }), [`changed ${name}`])
    // The old one stays where it was, but the test now reads the other one.
    const behind = { [snapshot]: other, [`${file}.snapshot`]: screen }
    assert.deepEqual(found("place-behind", behind), [`changed ${name}`])
    assert.deepEqual(found("place-no-screen", { [snapshot]: null }), [`removed ${name}`])
  })

  test("is not mistaken for another one that moved", () => {
    // The other file still has the helper as it was.
    const changed = moved.replace("limit = 3", "limit = 30")
    assert.deepEqual(found("place-helper", { [place]: changed }), [`changed ${file} › const limit`])
    assert.deepEqual(found("place-one-gone", { [secondPlace]: null }), [
      `removed ${second} › const limit`,
      `removed ${second} › const plans`,
      `removed ${second} › writes`,
    ])
  })

  test("is found when it reads another file or runs another way", () => {
    const elsewhere = moved.replace("test/plans/", "test/other/")
    assert.deepEqual(found("place-fixture", { [place]: elsewhere }), [
      `changed ${file} › const plans`,
    ])
    // npm test does not run the tests that need a server.
    const server = secondPlace.replace(".test.ts", ".int.test.ts")
    const changes = { [secondPlace]: null, [server]: moved.replace('"reads"', '"writes"') }
    assert.equal(found("place-server", changes).length, 3)
  })
})

test("nothing is found when all the tests of a folder move", () => {
  const now = treeOf(root.replace(/[\\/]$/, ""))
  const from = /^src\/db\//
  // A folder that does not exist, as deep as that of an engine: the tests of a real one would mix in.
  const to = "src/engines/moved/"
  const paths = now.paths.map((path) => path.replace(from, to))
  assert.ok(paths.filter((path) => path.startsWith(to) && path.endsWith(".test.ts")).length > 10)
  const moved = {
    paths,
    read: (path: string) =>
      path.startsWith(to)
        ? now
            .read(path.replace(to, "src/db/"))
            .replace(/(from|new URL\()(\s*)"\.\.\//g, '$1$2"../../')
        : now.read(path),
  }
  assert.deepEqual(compareTrees(now, moved, reader), [])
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
