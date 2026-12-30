// Panels and tabs are written in parallel: these tests keep them independent of each other.
import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { dirname, relative, resolve, sep } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { panels } from "./panels/index.ts"
import { mainPanels, sidebarPanels } from "./state.ts"
import { resultsTabs } from "./tabs/index.ts"

/** Matches the target of every form of import and re-export, on one line or several. */
const imports =
  /^(?:import\s+|import\s.*\sfrom\s+|export\s.*\sfrom\s+|\}\s*from\s+)"(.+?)"|\bimport\(\s*"(.+?)"/gm

/** The module a file belongs to: `schema` for `schema.ts`, `schema.test.ts` and `schema/a.ts`. */
function moduleOf(path: string): string {
  return (path.split(sep)[0] ?? "").split(".")[0] ?? ""
}

for (const folder of ["panels", "tabs"]) {
  test(`no module of src/ui/${folder} imports another one`, () => {
    const root = fileURLToPath(new URL(folder, import.meta.url))
    const files = globSync("**/*.ts", { cwd: root }).filter((file) => file !== "index.ts")
    assert.ok(files.length >= 5)
    const crossing: string[] = []
    for (const file of files) {
      const source = readFileSync(resolve(root, file), "utf8")
      for (const match of source.matchAll(imports)) {
        const target = match[1] ?? match[2] ?? ""
        if (!target.startsWith(".")) {
          continue
        }
        const path = relative(root, resolve(root, dirname(file), target))
        if (!path.startsWith("..") && moduleOf(path) !== moduleOf(file)) {
          crossing.push(`${file} imports ${target}`)
        }
      }
    }
    assert.deepEqual(crossing, [])
  })
}

test("every panel is registered once, in the order of its number", () => {
  assert.deepEqual(
    panels.map((panel) => panel.id),
    [...sidebarPanels, ...mainPanels],
  )
})

test("every tab is registered once", () => {
  const ids = resultsTabs.map((tab) => tab.id)
  assert.equal(new Set(ids).size, ids.length)
})
