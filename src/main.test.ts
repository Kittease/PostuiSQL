import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const main = fileURLToPath(new URL("./main.ts", import.meta.url))
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

function run(...args: string[]): string {
  return execFileSync(process.execPath, [main, ...args], { encoding: "utf8" })
}

test("--version prints the version from package.json", () => {
  assert.equal(run("--version"), `${manifest.version}\n`)
})

test("without --version it prints a placeholder", () => {
  assert.match(run(), /no interface yet/)
})
