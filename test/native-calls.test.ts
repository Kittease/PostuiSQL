import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { nativeCallOptions } from "../scripts/native-calls.ts"

const manifest = "src/ui/windows-console.ffi.json"

test("only the programs that open the console of Windows are built with its functions", () => {
  assert.deepEqual(nativeCallOptions("src/main.ts", undefined, "win32"), ["--ffi", manifest])
  assert.deepEqual(nativeCallOptions("./src/main.ts", undefined, "win32"), ["--ffi", manifest])
  assert.deepEqual(nativeCallOptions("src/main.ts", undefined, "darwin"), [])
  assert.deepEqual(nativeCallOptions("test/programs/types.ts", undefined, "win32"), [])
})

test("the target counts, and not the system that builds for it", () => {
  assert.deepEqual(nativeCallOptions("src/main.ts", "x86_64-windows-gnu", "darwin"), [
    "--ffi",
    manifest,
  ])
  assert.deepEqual(nativeCallOptions("src/main.ts", "x86_64-linux-gnu.2.31", "win32"), [])
})

test("the functions of the manifest are those that the module declares", () => {
  const source = readFileSync("src/ui/windows-console.ts", "utf8")
  const declared = [...source.matchAll(/^declare function (\w+)/gm)].map(([, name]) => name)
  const { functions }: { functions: { name: string }[] } = JSON.parse(
    readFileSync(manifest, "utf8"),
  )
  assert.deepEqual(
    functions.map(({ name }) => name),
    declared,
  )
})
