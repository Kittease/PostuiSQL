// The registries are made from the names of the files, so a mistake in a file must not go unseen.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { generatedModules, readGenerated, registeringFiles } from "../scripts/generate.ts"

/** Generates from the given files, on top of those a program always has. */
function generate(files: Record<string, string>): (name: string) => string {
  const modules = generatedModules(new Map(Object.entries(files)))
  return (name) => modules.get(name) ?? ""
}

/** The names in the list that a module exports, in order. */
function listed(source: string): string[] {
  const items = /= \[(.*)\]/s.exec(source)?.[1] ?? ""
  return items.split(",").flatMap((item) => (item.trim() === "" ? [] : [item.trim()]))
}

const actions = (name: string, order = "") => `${order}export function ${name}Actions() {}\n`

test("the generated modules are those of the files, whatever wrote them", () => {
  for (const [name, content] of generatedModules(registeringFiles())) {
    assert.equal(readGenerated(name), content, `${name} is out of date. Run npm run generate.`)
  }
})

describe("the order", () => {
  test("is that of the files that give one, and the path for the others", () => {
    const module = generate({
      "src/ui/help.actions.ts": actions("help", "export const order = 1000\n"),
      "src/ui/zoo.actions.ts": actions("zoo"),
      "src/ui/grid/copy.actions.ts": actions("copy"),
      "src/ui/shell.actions.ts": actions("shell", "export const order = 10\n"),
    })("actions.ts")
    assert.deepEqual(listed(module), ["shellActions", "copyActions", "zooActions", "helpActions"])
  })

  test("does not depend on that of the disk", () => {
    const files = [...registeringFiles()]
    const content = [...generatedModules(new Map(files))]
    assert.deepEqual([...generatedModules(new Map(files.reverse()))], content)
  })

  test("of panels goes down the sidebar, then down the main pane", () => {
    const panel = (name: string, place: string) =>
      `export const place = "${place}"\nexport const ${name}Panel = {}\n`
    const module = generate({
      "src/ui/panels/a.panel.ts": panel("a", "main"),
      "src/ui/panels/row-detail.panel.ts": panel("rowDetail", "sidebar"),
      "src/ui/panels/b.panel.ts": panel("b", "sidebar"),
    })
    assert.deepEqual(listed(module("panels.ts")), ["bPanel", "rowDetailPanel", "aPanel"])
    assert.match(module("ids.ts"), /sidebarPanels = \["b", "row-detail"\] as const/)
    assert.match(module("ids.ts"), /mainPanels = \["a"\] as const/)
  })
})

test("a state is under the name of its file, and commands are put in one list", () => {
  const module = generate({
    "src/ui/grid/row-detail.state.ts":
      "export type RowDetailState = number\nexport const createRowDetailState = () => 1\n",
    "src/cli/commands/query.commands.ts": "export const queryCommands = []\n",
    "src/ui/editor/query.commands.ts": "export function queryCommands() {}\n",
  })
  assert.match(module("states.ts"), /^ {2}rowDetail: RowDetailState$/m)
  assert.match(module("states.ts"), /^ {4}rowDetail: createRowDetailState\(\),$/m)
  assert.deepEqual(listed(module("commands.ts")), ["...queryCommands"])
  // Those typed in the interface are functions of the app, in a list of their own.
  assert.deepEqual(listed(module("ui-commands.ts")), ["queryCommands"])
})

describe("a state that every connection shares", () => {
  const state = (name: string, shared = "") =>
    `${shared}export type ${name}State = object\nexport const create${name}State = () => ({})\n`
  /** What is between the braces that follow a text. */
  const block = (module: string, start: string) =>
    module.slice(module.indexOf(start)).split("\n}\n")[0] ?? ""

  test("is in both types, where nothing replaces it, and is created once", () => {
    const module = generate({
      "src/ui/queue.state.ts": state("Queue"),
      "src/ui/panel-sizes.state.ts": state("PanelSizes", "export const shared = true\n"),
    })("states.ts")
    const sharedType = block(module, "export interface SharedStates")
    assert.match(sharedType, /^ {2}readonly panelSizes: PanelSizesState$/m)
    assert.doesNotMatch(sharedType, /queue/)
    const type = block(module, "export interface FeatureStates")
    assert.match(type, /^ {2}readonly panelSizes: PanelSizesState$/m)
    assert.match(type, /^ {2}queue: QueueState$/m)
    const createShared = block(module, "export function createSharedStates(): SharedStates")
    assert.match(createShared, /^ {4}panelSizes: createPanelSizesState\(\),$/m)
    assert.doesNotMatch(createShared, /queue/)
    const create = block(module, "export function createFeatureStates(shared: SharedStates)")
    assert.match(create, /^ {4}panelSizes: shared\.panelSizes,$/m)
    assert.match(create, /^ {4}queue: createQueueState\(\),$/m)
  })

  // A line that is nearly right must not give each connection its own without a word.
  for (const line of [
    "export const shared = false",
    "export const shared = 1",
    "export const shared = true as const",
    "export const shared: boolean = true",
    "export let shared = true",
  ]) {
    test(`is refused when it is written as "${line}"`, () => {
      const files = { "src/ui/grid/a.state.ts": state("A", `${line}\n`) }
      assert.throws(
        () => generate(files),
        /^Error: src\/ui\/grid\/a\.state\.ts: write "export const shared = true"/,
      )
    })
  }
})

test("an engine and its driver are found in its folder, each in its own list", () => {
  const modules = generate({
    "src/engines/zeta/zeta.engine.ts": "export const zetaEngine = {}\n",
    "src/engines/alpha/alpha.engine.ts": "export const alphaEngine = {}\n",
    "src/engines/alpha/alpha.driver.ts": "export function createAlphaDriver() {}\n",
    "src/engines/alpha/rows.ts": "",
    "src/ui/beta.engine.ts": "",
    "src/ui/beta.driver.ts": "",
  })
  const module = modules("engines.ts")
  assert.deepEqual(listed(module), ["alphaEngine", "zetaEngine"])
  assert.match(module, /from "\.\.\/engines\/zeta\/zeta\.engine\.ts"/)
  // An engine without a driver is not usable yet, and stops nothing.
  assert.deepEqual(listed(modules("drivers.ts")), ["createAlphaDriver"])
})

test("a driver that does not export what creates it is refused", () => {
  const files = { "src/engines/alpha/alpha.driver.ts": "export const alphaDriver = {}\n" }
  assert.throws(() => generate(files), /alpha\.driver\.ts must export createAlphaDriver/)
})

test("tests and other files register nothing", () => {
  const module = generate({
    "src/ui/a.actions.test.ts": "",
    "src/ui/actions.ts": "",
    "src/cli/a.actions.ts": "",
    "src/ui/a.panel.ts": "",
  })
  assert.deepEqual(listed(module("actions.ts")), [])
  assert.deepEqual(listed(module("panels.ts")), [])
})

describe("a mistake is refused with what to do", () => {
  const refused: [what: string, files: Record<string, string>, message: RegExp][] = [
    [
      "another name than that of the file",
      { "src/ui/grid/copy.actions.ts": actions("grid") },
      /^Error: src\/ui\/grid\/copy\.actions\.ts must export copyActions/,
    ],
    [
      "a state without its type",
      { "src/ui/a.state.ts": "export function createAState() {}\n" },
      /a\.state\.ts must export AState/,
    ],
    [
      "a panel without a place",
      { "src/ui/panels/a.panel.ts": "export const aPanel = {}\n" },
      /a\.panel\.ts must say where it is: export const place = "sidebar"/,
    ],
    [
      "the same name in two folders",
      { "src/ui/a/copy.actions.ts": actions("copy"), "src/ui/b/copy.actions.ts": actions("copy") },
      /a\/copy\.actions\.ts and src\/ui\/b\/copy\.actions\.ts register the same name/,
    ],
    [
      "an order that is not a number",
      { "src/ui/a.actions.ts": actions("a", "export const order = first\n") },
      /a\.actions\.ts: write the order as a whole number/,
    ],
    ["a capital letter", { "src/ui/rowDetail.actions.ts": "" }, /name the file with small letters/],
  ]
  for (const [what, files, message] of refused) {
    test(what, () => assert.throws(() => generate(files), message))
  }
})

test("the linter accepts lists and imports of every length", (t) => {
  const root = fileURLToPath(new URL("..", import.meta.url))
  // In a directory of its own, since the linter leaves dist/ out.
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const files: Record<string, string> = {}
  for (const name of ["a", "a-2", "a-10", "change-queue-of-every-table", "zoo"]) {
    const code = name.replace(/-(.)/g, (_, letter: string) => letter.toUpperCase())
    const type = code.slice(0, 1).toUpperCase() + code.slice(1)
    files[`src/ui/${name}.actions.ts`] = actions(code)
    files[`src/ui/grid/${name}.state.ts`] =
      `export interface ${type}State {}\nexport function create${type}State() {}\n`
    files[`src/ui/tabs/${name}.tab.ts`] = `export const ${code}Tab = {}\n`
    files[`src/ui/panels/${name}.panel.ts`] =
      `export const place = "main"\nexport const ${code}Panel = {}\n`
    files[`src/cli/commands/${name}.commands.ts`] = `export const ${code}Commands = []\n`
  }
  copyFileSync(join(root, "biome.json"), join(directory, "biome.json"))
  for (const [name, content] of generatedModules(new Map(Object.entries(files)))) {
    writeFileSync(join(directory, name), content)
  }
  const biome = fileURLToPath(import.meta.resolve("@biomejs/biome/bin/biome"))
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [biome, "check", "--error-on-warnings", "."],
    { cwd: directory, encoding: "utf8" },
  )
  assert.equal(status, 0, stdout + stderr)
})
