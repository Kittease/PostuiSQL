// What a build gets of the usage profile: see scripts/usage.ts.
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, describe, test } from "node:test"
import { usageBlocksPath, usagePath, withUsage } from "../scripts/usage.ts"

const bench = join("test", "programs", "bench.ts")

/** A project with these files, each of which holds its own path. */
function project(...files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "postuisql-"))
  after(() => rmSync(root, { recursive: true, force: true }))
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), file)
  }
  return root
}

const sources = [
  "package.json",
  "tsconfig.json",
  join("src", "main.ts"),
  join("src", "ui", "app.ts"),
  join("node_modules", "tui", "index.ts"),
  bench,
]

describe("the usage profile", () => {
  test("is in the repository, with the names of the blocks", () => {
    const root = join(import.meta.dirname, "..")
    assert.ok(existsSync(join(root, usagePath)))
    // scriptc finds the second file by the name of the first.
    assert.equal(usageBlocksPath, usagePath.replace(/\.profdata$/, ".blocks"))
    assert.match(readFileSync(join(root, usageBlocksPath), "utf8"), /^scriptc-profile-blocks 1\n/)
  })

  test("is given to the app", () => {
    const root = project(...sources, usagePath)
    for (const entry of ["src/main.ts", "./src/main.ts", join("src", "main.ts")]) {
      assert.deepEqual(withUsage(entry, root), { entry, options: ["--profile-use", usagePath] })
    }
  })

  test("is given to a bench, compiled in the place of the app", () => {
    const root = project(...sources, usagePath)
    const { entry, options } = withUsage(bench, root)
    assert.deepEqual(options, ["--profile-use", usagePath])
    const copy = join("dist", "entries", "bench")
    assert.equal(entry, join(copy, "src", "main.ts"))
    const program = readFileSync(join(root, entry), "utf8")
    assert.equal(program, 'import "../test/programs/bench.ts"\n')
    // The rest is that of the project, where the names of the functions come from.
    for (const file of sources.filter((file) => file !== join("src", "main.ts"))) {
      assert.equal(readFileSync(join(root, copy, file), "utf8"), file)
    }
    // A file that is gone since the last build must not stay.
    rmSync(join(root, "src", "ui"), { recursive: true })
    withUsage(bench, root)
    assert.ok(!existsSync(join(root, copy, "src", "ui")))
  })

  test("is not given to another program, nor when there is none", () => {
    const nothing = (entry: string) => ({ entry, options: [] })
    const other = "test/programs/auth.ts"
    assert.deepEqual(withUsage(other, project(...sources, usagePath)), nothing(other))
    for (const entry of ["src/main.ts", bench]) {
      assert.deepEqual(withUsage(entry, project(...sources)), nothing(entry))
    }
  })
})
