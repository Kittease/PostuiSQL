// Proves that the secret store behaves the same once compiled to native code.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const program = "test/native/secrets.ts"
const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
const binary = join(directory, process.platform === "win32" ? "secrets.exe" : "secrets")

function run(command: string, args: string[]) {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd: root, encoding: "utf8" })
  return { status, stdout, stderr }
}

after(() => {
  rmSync(directory, { recursive: true, force: true })
})

test("the secret store works in a native executable", () => {
  const build = run(process.execPath, ["scripts/build.ts", program, binary])
  assert.equal(build.status, 0, build.stdout + build.stderr)
  assert.doesNotMatch(build.stdout + build.stderr, /defer/)

  const args = ["--fake", process.execPath]
  const native = run(binary, args)
  assert.equal(native.status, 0, native.stderr)
  assert.match(native.stdout, /win32 keychain true\nwin32 environment\n/)
  assert.match(native.stdout, /unavailable .*secret-tool command is not installed/)
  assert.deepEqual(native, run(process.execPath, [program, ...args]))
})
