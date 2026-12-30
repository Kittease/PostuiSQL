// Proves that the type codecs compile without Node islands and work the same once native.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const program = join("test", "programs", "types.ts")

function run(command: string, args: string[]) {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd: root, encoding: "utf8" })
  return { status, stdout, stderr }
}

test("the type codecs give the same results natively and with Node", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const executable = join(directory, "types.exe")
  const build = run(process.execPath, ["scripts/build.ts", program, executable])
  assert.equal(build.status, 0, build.stdout + build.stderr)
  // scriptc can succeed and still report statements that throw, or behave differently from Node.
  assert.doesNotMatch(build.stdout + build.stderr, /defer|warning/)

  const expected = run(process.execPath, [program])
  assert.equal(expected.status, 0, expected.stderr)
  assert.doesNotMatch(expected.stdout, /unexpected error/)
  assert.deepEqual(run(executable, []), expected)
})
