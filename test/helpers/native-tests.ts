// Runs integration tests again, compiled to native executables, for the folder of an engine.
//
// `test/connection-native.int.test.ts` does the same for most of those of PostgreSQL. It keeps its
// own code, because `npm run guard:tests` refuses that a helper leaves a test of v0.1.0.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { globSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { buildLimit } from "../../scripts/limits.ts"

const root = fileURLToPath(new URL("../..", import.meta.url))

/** The line of a test that is not compiled. What follows it says why. */
const excluded = /^\/\/ Not run natively: \S/m

/** How long a build can take: it only catches a hang. */
const limitMs = 300_000

/** The same for a run, which can wait until other files have left the servers that they share. */
const runLimitMs = 1_200_000

/**
 * Declares one test for each file of tests that a pattern finds, from the root of the repository.
 * It passes when the file compiles without a warning, and all its tests pass natively.
 */
export function passNatively(pattern: string): void {
  const files = globSync(pattern, { cwd: root })
    .filter((file) => !excluded.test(readFileSync(join(root, file), "utf8")))
    .sort()

  test("there are tests to run natively", () => assert.ok(files.length > 0, pattern))

  for (const file of files) {
    test(`${file} passes as a native executable`, (t) => {
      const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
      t.after(() => rmSync(directory, { recursive: true, force: true }))
      const executable = join(directory, "tests.exe")
      const run = (command: string, args: readonly string[], timeout: number) => {
        const result = spawnSync(command, args, { cwd: root, encoding: "utf8", timeout })
        const reason = result.error === undefined ? "" : `\n${result.error.message}`
        return { status: result.status, output: result.stdout + result.stderr + reason }
      }
      const args = ["scripts/build.ts", file, executable]
      const build = run(process.execPath, args, buildLimit(limitMs))
      assert.equal(build.status, 0, build.output)
      // scriptc can succeed and still report statements that throw, or behave differently from Node.
      assert.doesNotMatch(build.output, /defer|warning/)

      const { status, output } = run(executable, [], runLimitMs)
      assert.equal(status, 0, output)
      assert.match(output, /pass [1-9]\d*\n/)
      assert.match(output, /fail 0\n/)
    })
  }
}
