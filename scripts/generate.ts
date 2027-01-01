// Writes the registries of src/generated/ from the names of the files: node scripts/generate.ts
//
// A feature registers itself by the name of its file, so that two features never edit the same line.
// The generated modules are not tracked by git. npm install writes them, and so does every npm script
// that reads them, before it starts.
import {
  globSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join, sep } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const folder = "src/generated"

/** What one kind of file registers. `<name>.panel.ts` exports `<name>Panel`, for instance. */
interface Kind {
  /** The end of the file names, without `.ts`. */
  readonly suffix: string
  readonly folder: string
}

const panel: Kind = { suffix: "panel", folder: "src/ui/panels/" }
const tab: Kind = { suffix: "tab", folder: "src/ui/tabs/" }
const actions: Kind = { suffix: "actions", folder: "src/ui/" }
const feature: Kind = { suffix: "feature", folder: "src/ui/" }
const state: Kind = { suffix: "state", folder: "src/ui/" }
const commands: Kind = { suffix: "commands", folder: "src/cli/commands/" }
/** The commands typed after `:` in the interface. */
const uiCommands: Kind = { suffix: "commands", folder: "src/ui/" }
const engine: Kind = { suffix: "engine", folder: "src/engines/" }
const driver: Kind = { suffix: "driver", folder: "src/engines/" }
const kinds: readonly Kind[] = [panel, tab, actions, feature, state, commands, engine, driver]

/** A file that registers something. */
interface Entry {
  readonly path: string
  readonly source: string
  /** The name of the file up to its suffix, such as `row-detail`. */
  readonly id: string
  /** The name in code, such as `rowDetail`. */
  readonly name: string
  readonly order: number
}

/** The order of a file that does not export one: after those of the shell, before the help. */
const defaultOrder = 100

function capitalized(text: string): string {
  return text.slice(0, 1).toUpperCase() + text.slice(1)
}

/** Compares two paths in the same way on every system, whatever its language. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** The files of a kind, by their order, then by their path. */
function entriesOf({ suffix, folder }: Kind, files: ReadonlyMap<string, string>): Entry[] {
  const entries: Entry[] = []
  for (const [path, source] of files) {
    if (!path.startsWith(folder) || !path.endsWith(`.${suffix}.ts`)) {
      continue
    }
    const id = path.slice(path.lastIndexOf("/") + 1, -`.${suffix}.ts`.length)
    if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id)) {
      throw new Error(`${path}: name the file with small letters, digits and single dashes.`)
    }
    const name = id.replace(/-(.)/g, (_, letter: string) => letter.toUpperCase())
    const twin = entries.find((entry) => entry.name === name)
    if (twin !== undefined) {
      throw new Error(`${twin.path} and ${path} register the same name. Rename one of them.`)
    }
    const wanted =
      suffix === state.suffix
        ? [`create${capitalized(name)}State`, `${capitalized(name)}State`]
        : suffix === driver.suffix
          ? [`create${capitalized(name)}Driver`]
          : [name + capitalized(suffix)]
    for (const one of wanted) {
      if (
        !new RegExp(`^export (const|function|interface|type|class) ${one}\\b`, "m").test(source)
      ) {
        throw new Error(`${path} must export ${one}: that is what registers it.`)
      }
    }
    const order = /^export const order = (.*)$/m.exec(source)?.[1] ?? String(defaultOrder)
    if (!/^\d+$/.test(order)) {
      throw new Error(
        `${path}: write the order as a whole number, as in "export const order = 50".`,
      )
    }
    entries.push({ path, source, id, name, order: Number(order) })
  }
  return entries.sort((a, b) => a.order - b.order || compare(a.path, b.path))
}

/** Writes a list as the formatter does: on one line when it fits, or when an import has one name. */
function list(before: string, items: readonly string[], after: string, space = ""): string {
  const line = `${before}${space}${items.join(", ")}${space}${after}`
  return line.length <= 100 || (space !== "" && items.length === 1)
    ? line
    : `${before}\n${items.map((item) => `  ${item},\n`).join("")}${after}`
}

interface Import {
  readonly path: string
  readonly names: readonly string[]
}

/** Writes a module: its imports, sorted by path, then its declarations. */
function moduleOf(imports: readonly Import[], declarations: readonly string[]): string {
  const lines = [...imports]
    .sort((a, b) => compare(a.path, b.path))
    .map(({ path, names }) => {
      const from = `from "${path.replace(/^src\//, "../")}"`
      const [only = ""] = names
      return names.length === 1 && only.startsWith("type ")
        ? `import type { ${only.slice("type ".length)} } ${from}`
        : list("import {", names, `} ${from}`, " ")
    })
  const head = [
    "// Generated by scripts/generate.ts from the names of the files. Do not edit.",
    "// biome-ignore-all assist/source/organizeImports: sorted by the script that writes them.",
  ].join("\n")
  const top = [head, ...lines].join("\n")
  return `${[top, ...declarations].join("\n\n")}\n`
}

/** A module that lists what the files of a kind export. */
function listModule(
  kind: Kind,
  entries: readonly Entry[],
  type: Import,
  constant: string,
  comment: string,
): string {
  const exported = ({ name }: Entry) =>
    kind === driver ? `create${capitalized(name)}Driver` : name + capitalized(kind.suffix)
  const spread = kind === commands ? "..." : ""
  const [typeName = ""] = type.names
  return moduleOf(
    [
      { path: type.path, names: [`type ${typeName}`] },
      ...entries.map((entry) => ({ path: entry.path, names: [exported(entry)] })),
    ],
    [
      `/** ${comment} */\n${list(
        `export const ${constant}: readonly ${typeName}[] = [`,
        entries.map((entry) => spread + exported(entry)),
        "]",
      )}`,
    ],
  )
}

function placeOf({ path, source }: Entry): string {
  const place = /^export const place = "(sidebar|main)"$/m.exec(source)?.[1]
  if (place === undefined) {
    throw new Error(`${path} must say where it is: export const place = "sidebar", or "main".`)
  }
  return place
}

/** The names of the panels and tabs, apart from them: the state needs them, and they need it. */
function idsModule(panels: readonly Entry[], tabs: readonly Entry[]): string {
  const constant = (name: string, comment: string, entries: readonly Entry[]) =>
    `/** ${comment} */\n${list(
      `export const ${name} = [`,
      entries.map(({ id }) => `"${id}"`),
      "] as const",
    )}`
  const at = (place: string) => panels.filter((entry) => placeOf(entry) === place)
  return moduleOf(
    [],
    [
      constant("sidebarPanels", "The panels of the sidebar, from top to bottom.", at("sidebar")),
      constant("mainPanels", "The panels of the main pane, from top to bottom.", at("main")),
      constant("tabIds", "The tabs of the results panel, in the order of the strip.", tabs),
    ],
  )
}

/** Whether every connection has the same object of a state. Without the line, each has its own. */
function isShared({ path, source }: Entry): boolean {
  const written = /^export (?:const|let|var|function) shared\b.*$/m.exec(source)?.[0]
  if (written === undefined) {
    return false
  }
  if (written !== "export const shared = true") {
    throw new Error(
      `${path}: write "export const shared = true" for a state that every connection shares, or remove the line.`,
    )
  }
  return true
}

/** The states of the features: those that every connection shares, and those that each has. */
function statesModule(entries: readonly Entry[]): string {
  const type = ({ name }: Entry) => `${capitalized(name)}State`
  const shared = entries.filter(isShared)
  const field = (entry: Entry) =>
    `  ${shared.includes(entry) ? "readonly " : ""}${entry.name}: ${type(entry)}\n`
  const created = (entry: Entry) => `    ${entry.name}: create${type(entry)}(),\n`
  const given = (entry: Entry) =>
    shared.includes(entry) ? `    ${entry.name}: shared.${entry.name},\n` : created(entry)
  const lines = (from: readonly Entry[], line: (entry: Entry) => string) => from.map(line).join("")
  // The linter refuses an empty interface and a parameter that nothing reads.
  const none = shared.length === 0
  const sharedType = `/** The states that every connection shares. None can be replaced: the others would keep the old one. */\nexport interface SharedStates {\n${lines(shared, field)}}`
  const sharedFunction = `/** Creates the states that every connection shares, as they are when the app starts. */\nexport function createSharedStates(): SharedStates {\n  return {\n${lines(shared, created)}  }\n}`
  return moduleOf(
    entries.map((entry) => ({
      path: entry.path,
      names: [`create${type(entry)}`, `type ${type(entry)}`],
    })),
    [
      ...(none ? [] : [sharedType]),
      `/** The state of each feature, under its name. */\nexport interface FeatureStates {\n${lines(entries, field)}}`,
      ...(none ? [] : [sharedFunction]),
      `/** Creates the state of each feature for one connection, with the shared ones it is given. */\nexport function createFeatureStates(${none ? "" : "shared: SharedStates"}): FeatureStates {\n  return {\n${lines(entries, given)}  }\n}`,
    ],
  )
}

/**
 * The content of every generated module, by its name.
 *
 * @param files the files that register something: their source by their path from the root, with `/`.
 */
export function generatedModules(files: ReadonlyMap<string, string>): Map<string, string> {
  const panels = entriesOf(panel, files)
  // The number of a panel is its place on the screen: down the sidebar, then down the main pane.
  const numbered = ["sidebar", "main"].flatMap((place) =>
    panels.filter((entry) => placeOf(entry) === place),
  )
  const tabs = entriesOf(tab, files)
  const ui = (name: string): Import => ({ path: "src/ui/panel.ts", names: [name] })
  return new Map([
    ["ids.ts", idsModule(panels, tabs)],
    ["states.ts", statesModule(entriesOf(state, files))],
    [
      "panels.ts",
      listModule(
        panel,
        numbered,
        ui("Panel"),
        "panels",
        "Every panel, in the order of its number.",
      ),
    ],
    [
      "tabs.ts",
      listModule(
        tab,
        tabs,
        ui("ResultsTab"),
        "resultsTabs",
        "Every tab, in the order of the strip.",
      ),
    ],
    [
      "actions.ts",
      listModule(
        actions,
        entriesOf(actions, files),
        ui("ActionSet"),
        "actionSets",
        "Every set of actions. Within a context, the help and the hints follow this order.",
      ),
    ],
    [
      "features.ts",
      listModule(
        feature,
        entriesOf(feature, files),
        ui("Feature"),
        "features",
        "What features add to the shell. The last one is drawn above the others.",
      ),
    ],
    [
      "commands.ts",
      listModule(
        commands,
        entriesOf(commands, files),
        { path: "src/cli/definition.ts", names: ["Command"] },
        "commands",
        "Every command, in the order of the help.",
      ),
    ],
    [
      "ui-commands.ts",
      listModule(
        uiCommands,
        entriesOf(uiCommands, files),
        ui("CommandSet"),
        "commandSets",
        "Every set of commands typed after `:`, in the order of the help.",
      ),
    ],
    [
      "engines.ts",
      listModule(
        engine,
        entriesOf(engine, files),
        { path: "src/core/engine.ts", names: ["Engine"] },
        "engines",
        "Every engine. Their order means nothing: look for one by its id.",
      ),
    ],
    [
      "drivers.ts",
      listModule(
        driver,
        entriesOf(driver, files),
        { path: "src/core/engine.ts", names: ["DriverFactory"] },
        "driverFactories",
        "What creates the driver of each engine. Only src/services.ts uses it.",
      ),
    ],
  ])
}

/** Reads the files that register something. */
export function registeringFiles(): Map<string, string> {
  const pattern = `src/{ui,cli,engines}/**/*.{${kinds.map(({ suffix }) => suffix).join(",")}}.ts`
  const paths = globSync(pattern, { cwd: root }).map((path) => path.split(sep).join("/"))
  return new Map(paths.map((path) => [path, readFileSync(join(root, path), "utf8")]))
}

/** The content of a generated module on the disk, or null when there is none. */
export function readGenerated(name: string): string | null {
  try {
    return readFileSync(join(root, folder, name), "utf8")
  } catch {
    return null
  }
}

function write(): void {
  const modules = generatedModules(registeringFiles())
  const directory = join(root, folder)
  mkdirSync(directory, { recursive: true })
  for (const [name, content] of modules) {
    // Another script may be reading it: it is replaced at once, and only when it changes.
    if (readGenerated(name) !== content) {
      const temporary = join(directory, `${name}.${process.pid}.tmp`)
      writeFileSync(temporary, content)
      renameSync(temporary, join(directory, name))
      console.log(`Wrote ${folder}/${name}`)
    }
  }
  // Left by another version of this script, they would still be compiled.
  for (const name of readdirSync(directory)) {
    if (name.endsWith(".ts") && !modules.has(name)) {
      rmSync(join(directory, name))
    }
  }
}

if (import.meta.main) {
  try {
    write()
  } catch (error) {
    console.error(`No registry written. ${error instanceof Error ? error.message : error}`)
    process.exitCode = 1
  }
}
