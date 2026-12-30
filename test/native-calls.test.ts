import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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

test("a project gets the functions when it has the module, even if it lost the manifest", (t) => {
  const root = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const options = () => nativeCallOptions("dist/native-check.ts", undefined, "win32", root)
  assert.deepEqual(options(), [])
  mkdirSync(join(root, "src", "ui"), { recursive: true })
  writeFileSync(join(root, "src", "ui", "windows-console.ts"), "")
  assert.deepEqual(options(), ["--ffi", manifest])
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
