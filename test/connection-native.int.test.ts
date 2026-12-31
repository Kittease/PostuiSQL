// Runs the integration tests of src/pg, src/db and src/engines/postgresql again, compiled to native
// executables.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { globSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { fileURLToPath } from "node:url"
import { buildLimit } from "../scripts/limits.ts"

const root = fileURLToPath(new URL("..", import.meta.url))

/** The line of a test that scriptc cannot compile. What follows it says why. */
const excluded = /^\/\/ Not run natively: \S/m

/**
 * How long a build or a run can take. The longest run reads a million rows in pages, and was seen to
 * take more than 2 minutes on a very busy machine.
 */
const limitMs = 300_000

const files = globSync("src/{pg,db}/**/*.int.test.ts", { cwd: root }).sort()
// Those of the driver of PostgreSQL, and of what only this engine has.
files.push(...globSync("src/engines/postgresql/**/*.int.test.ts", { cwd: root }).sort())

test("there are tests to run", () => assert.ok(files.length > 0))

for (const file of files) {
  if (!excluded.test(readFileSync(join(root, file), "utf8"))) {
    test(`${file} passes as a native executable`, (t) => runNatively(t, file))
  }
}

function runNatively(t: TestContext, file: string): void {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const executable = join(directory, "connection.exe")
  const run = (command: string, args: string[], timeout: number) => {
    const options = { cwd: root, encoding: "utf8", timeout } as const
    const { status, stdout, stderr } = spawnSync(command, args, options)
    const stopped = status === null ? `\n${command} was stopped, after ${timeout} ms at most.` : ""
    return { status, output: stdout + stderr + stopped }
  }
  const build = run(process.execPath, ["scripts/build.ts", file, executable], buildLimit(limitMs))
  assert.equal(build.status, 0, build.output)
  // scriptc can succeed and still report statements that throw, or behave differently from Node.
  assert.doesNotMatch(build.output, /defer|warning/)

  const { status, output } = run(executable, [], limitMs)
  assert.equal(status, 0, output)
  assert.match(output, /pass [1-9]\d*\n/)
  assert.match(output, /fail 0\n/)
}
