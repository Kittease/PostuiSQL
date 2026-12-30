// Proves that the external editor compiles without Node islands and works the same once native.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const program = join("test", "programs", "external-editor.ts")

const script = `const { readFileSync, writeFileSync } = require("node:fs")
const [action, file] = process.argv.slice(2)
console.log(action + " on the terminal")
if (action !== "nothing") writeFileSync(file, readFileSync(file, "utf8").toUpperCase())
if (action === "fail") process.exitCode = 3
`

test("the external editor works natively as with Node", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const executable = join(directory, "editor.exe")
  const build = spawnSync(process.execPath, ["scripts/build.ts", program, executable], {
    cwd: root,
    encoding: "utf8",
  })
  assert.equal(build.status, 0, build.stdout + build.stderr)

  const editor = join(directory, "my editor.cjs")
  writeFileSync(editor, script)
  const run = (command: string, args: string[]) => {
    const { status, stdout, stderr } = spawnSync(command, args, {
      cwd: directory,
      env: { ...process.env, TEST_EDITOR: `"${process.execPath}" "${editor}"` },
      encoding: "utf8",
    })
    return { status, stdout, stderr }
  }
  const expected = {
    status: 0,
    stdout: `upper on the terminal
saved "SELECT 'É漢'"
0 files left
nothing on the terminal
saved "select 1;\\n"
0 files left
fail on the terminal
Text unchanged: the editor failed (code 3).
0 files left
`,
    stderr: "",
  }
  assert.deepEqual(run(process.execPath, [join(root, program)]), expected)
  assert.deepEqual(run(executable, []), expected)
})
