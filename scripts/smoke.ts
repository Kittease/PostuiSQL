// Runs native executables and compares them with the same programs run by Node: the app, built
// by npm run build, and a minimal tui program, built here.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { resolve } from "node:path"
import manifest from "../package.json" with { type: "json" }
import { binaryPath, tuiBinaryPath } from "./paths.ts"

function run(command: string, args: string[], input = "") {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    encoding: "utf8",
    input,
    timeout: 10_000,
  })
  if (error) {
    throw new Error(`Could not run ${command}: ${error.message}. Run npm run build first.`)
  }
  return { status, stdout, stderr }
}

for (const args of [["--version"], []]) {
  const native = run(resolve(binaryPath), args)
  assert.equal(native.status, 0, native.stderr)
  assert.deepEqual(native, run(process.execPath, ["src/main.ts", ...args]))
  if (args[0] === "--version") {
    assert.equal(native.stdout, `${manifest.version}\n`)
  }
}

const tuiProgram = "test/fixtures/tui.ts"
const build = spawnSync(process.execPath, ["scripts/build.ts", tuiProgram, tuiBinaryPath], {
  stdio: "inherit",
})
assert.equal(build.status, 0, `${tuiProgram} does not build to native code. See the errors above.`)

const native = run(resolve(tuiBinaryPath), [], "shop-local\n")
assert.equal(native.status, 0, native.stderr)
assert.deepEqual(native, run(process.execPath, [tuiProgram], "shop-local\n"))
for (const expected of ["Picked: customers", "Answer: shop-local", "Stopped"]) {
  assert.ok(native.stdout.includes(expected), `The tui program did not print "${expected}".`)
}

console.log(`Smoke test passed: ${binaryPath} ${manifest.version}, ${tuiBinaryPath}`)
