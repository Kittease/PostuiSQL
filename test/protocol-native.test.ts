// Proves that the wire protocol compiles without Node islands and works the same once native.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const program = join("test", "programs", "protocol.ts")

test("the wire protocol gives the same results natively and with Node", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const executable = join(directory, "protocol.exe")
  const run = (command: string, args: string[]) => {
    const { status, stdout, stderr } = spawnSync(command, args, { cwd: root, encoding: "utf8" })
    return { status, stdout, stderr }
  }
  const build = run(process.execPath, ["scripts/build.ts", program, executable])
  assert.equal(build.status, 0, build.stdout + build.stderr)
  // scriptc can succeed and still report statements that throw, or behave differently from Node.
  assert.doesNotMatch(build.stdout + build.stderr, /defer|warning/)

  const expected = run(process.execPath, [program])
  assert.equal(expected.status, 0, expected.stderr)
  assert.match(expected.stdout, /"row":\["42",null,"","é","😀\u00a0"\]/)
  assert.deepEqual(run(executable, []), expected)
})
