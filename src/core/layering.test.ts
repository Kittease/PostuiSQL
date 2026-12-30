import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { dirname, resolve, sep } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const core = fileURLToPath(new URL(".", import.meta.url))

/** Matches the target of every form of import and re-export, on one line or several. */
const imports =
  /^(?:import\s+|import\s.*\sfrom\s+|export\s.*\sfrom\s+|\}\s*from\s+)"(.+?)"|\bimport\(\s*"(.+?)"/gm

test("src/core imports nothing of ours from outside its folder", () => {
  const files = globSync("**/*.ts", { cwd: core }).map((file) => resolve(core, file))
  assert.ok(files.length > 10)
  const outside: string[] = []
  for (const file of files) {
    for (const match of readFileSync(file, "utf8").matchAll(imports)) {
      const target = (match[1] ?? match[2]) as string
      const inside = target.startsWith(".")
        ? resolve(dirname(file), target).startsWith(core)
        : file.endsWith(".test.ts") && target.startsWith("node:")
      if (!inside) {
        outside.push(`${file.slice(core.length).split(sep).join("/")} imports ${target}`)
      }
    }
  }
  assert.deepEqual(outside, [])
})
