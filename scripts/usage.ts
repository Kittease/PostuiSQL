// The usage profile: how often each part of PostuiSQL runs when someone works with it. scriptc compiles
// what runs for speed, and the rest to be small. `npm run record:usage` makes it again.
//
// It has nothing to do with the connection profiles of PostuiSQL.
import { cpSync, existsSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join, posix, relative, sep } from "node:path"

/** The counts of each function that ran. */
export const usagePath = join("usage", "app.profdata")

/**
 * The same by the names of the blocks of each function, and the names of the functions that never
 * ran. scriptc finds it by its name, for the functions that changed since the recording.
 */
export const usageBlocksPath = join("usage", "app.blocks")

const app = "src/main.ts"

/** The programs that measure the app: they must run the code that its users have. */
const benches: ReadonlySet<string> = new Set([
  "test/programs/bench.ts",
  "test/programs/bench-added.ts",
])

const slashed = (entry: string) => posix.normalize(entry.split(sep).join("/"))

/** Whether an entry is the app, or a program that measures it. */
export function isApp(entry: string): boolean {
  const file = slashed(entry)
  return file === app || benches.has(file)
}

/**
 * Copies what a bench is made of to `dist/`, with the bench in the place of the app.
 *
 * scriptc names a function after the path of its module from the entry, and after the file of the
 * entry. A program only finds its functions in the profile of the app when all of these are those of
 * the app, `tui` included: a link to it would not do.
 */
function entryInPlaceOfApp(bench: string, root: string): string {
  const copy = join("dist", "entries", basename(bench, ".ts"))
  rmSync(join(root, copy), { recursive: true, force: true })
  const parts = ["src", dirname(bench), join("node_modules", "tui"), "package.json"]
  for (const part of [...parts, "tsconfig.json"]) {
    cpSync(join(root, part), join(root, copy, part), { recursive: true })
  }
  const entry = join(copy, app)
  const target = relative(dirname(app), bench).split(sep).join("/")
  writeFileSync(join(root, entry), `import ${JSON.stringify(target)}\n`)
  return entry
}

/**
 * What to compile for an entry, with the options that give it the usage profile. Programs that are
 * neither the app nor a measure of it get none.
 *
 * @param root the directory of the project, where scriptc runs.
 */
export function withUsage(entry: string, root = "."): { entry: string; options: string[] } {
  const file = slashed(entry)
  if (!existsSync(join(root, usagePath)) || !isApp(entry)) {
    return { entry, options: [] }
  }
  return {
    entry: file === app ? entry : entryInPlaceOfApp(file, root),
    options: ["--profile-use", usagePath],
  }
}
