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

/** Command lines and the exit code each must end with. */
const scenarios: [status: number, ...args: string[]][] = [
  [0, "--version"],
  [0, "--help"],
  [0, "commands", "--help"],
  [0, "commands"],
  [0, "commands", "--format", "json"],
  [0, "commands", "--format=csv", "--no-color"],
  [2],
  [2, "comands"],
  [2, "commands", "--formt", "json"],
  [2, "commands", "--format", "xml"],
  [2, "postgres://me:secret@localhost/shop"],
]

for (const [status, ...args] of scenarios) {
  const native = run(resolve(binaryPath), args)
  assert.equal(native.status, status, `${args.join(" ")}: ${native.stderr}`)
  assert.deepEqual(native, run(process.execPath, ["src/main.ts", ...args]))
  assert.equal(native[status === 0 ? "stderr" : "stdout"], "")
  assert.doesNotMatch(native.stderr, /secret/)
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
