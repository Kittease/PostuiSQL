// Proves that the interface compiles without Node islands and draws the same screens once native.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const program = join("test", "programs", "ui.ts")

function run(command: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd: root, encoding: "utf8" })
  return { status, stdout, stderr }
}

test("the interface draws the same screens natively and with Node", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const executable = join(directory, "ui.exe")
  const build = run(process.execPath, "scripts/build.ts", program, executable)
  assert.equal(build.status, 0, build.stdout + build.stderr)

  const expected = run(process.execPath, program)
  assert.equal(expected.status, 0, expected.stderr)
  for (const text of [
    "shop-local",
    "Relations",
    "PostuiSQL needs a terminal",
    "The server closed",
    "close the help",
    "Connecting to shop 1 s",
    "Nothing is running",
    "This must be a whole number.",
    "sho2 user db 543 true true null",
    "■ revenue  ■ cost  ■ balance",
    "Nothing in this list matches",
    "▸ public",
    "▼ -47,080.13 (-5.1%) vs previous",
    "9,007,199,254,740,993.00",
    "+1,478 more",
    "Oct 2025",
    "row 1000000 of 1000000",
    "The rows could not be read",
    "2 problems in config.toml",
    "Z zoom",
    "✗ false",
    "\\xdeadbeef 4 B",
  ]) {
    assert.ok(expected.stdout.includes(text), `The program did not print "${text}".`)
  }
  assert.deepEqual(run(executable), expected)
})
