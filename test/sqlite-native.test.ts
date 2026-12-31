// The trial of SQLite for TSQL-147: what node:sqlite gives natively, and whether the interface goes
// on during a slow statement. It prints what it measured, for the systems that only CI has.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { fileURLToPath } from "node:url"
import { buildLimit } from "../scripts/limits.ts"

const root = fileURLToPath(new URL("..", import.meta.url))

/** The limit only catches a program that hangs. What it printed until then is kept. */
function run(command: string, args: string[], timeout = 180_000) {
  const options = { cwd: root, encoding: "utf8", timeout } as const
  const { status, stdout, stderr } = spawnSync(command, args, options)
  return { status, stdout, stderr }
}

/** Runs a program of `test/programs/` with Node, then natively. */
function runBoth(t: TestContext, name: string) {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 10 }))
  const executable = join(directory, `${name}.exe`)
  const program = join("test", "programs", `${name}.ts`)
  const build = run(
    process.execPath,
    ["scripts/build.ts", program, executable],
    buildLimit(300_000),
  )
  assert.equal(build.status, 0, build.stdout + build.stderr)
  assert.doesNotMatch(build.stdout + build.stderr, /defer|warning/)
  // Both run before anything is checked: a failure of one must not hide what the other does.
  return { node: run(process.execPath, [program]), native: run(executable, []) }
}

test("SQLite gives the same results natively and with Node", (t) => {
  const { node, native } = runBoth(t, "sqlite")
  assert.equal(node.status, 0, node.stderr)
  assert.match(node.stdout, /SQLITE_OPEN_READONLY alone: files unchanged, 2 files written/)
  assert.match(node.stdout, /and no attached database: files unchanged, 0 files written/)
  assert.match(
    node.stdout,
    /and an authorizer that refuses ATTACH: files unchanged, 0 files written/,
  )
  assert.deepEqual(native, node)
})

test("the interface goes on while another process runs a slow statement", (t) => {
  const { node, native } = runBoth(t, "sqlite-busy")
  const runs = Object.entries({ node, native })
  for (const [name, { status, stdout, stderr }] of runs) {
    console.log(`${process.platform}, ${name}: status ${status}\n${stdout}${stderr}`)
  }
  for (const [, { status, stdout, stderr }] of runs) {
    assert.equal(status, 0, stderr)
    const { slow, pause, stop, lost, check } = JSON.parse(stdout.trim().split("\n").at(-1) ?? "")
    assert.ok(pause < slow / 2, `a pause of ${pause} ms in a statement of ${slow} ms`)
    assert.ok(stop < slow / 2, `stopped after ${stop} ms`)
    assert.equal(lost, "0")
    assert.equal(check, "ok")
  }
})
