// Runs the native executable and compares it with the same program run by Node.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { resolve } from "node:path"
import manifest from "../package.json" with { type: "json" }
import { binaryPath } from "./paths.ts"

function run(command: string, args: string[]) {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    encoding: "utf8",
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

console.log(`Smoke test passed: ${binaryPath} ${manifest.version}`)
