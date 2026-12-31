// Records the real program on a copy of the seed: node record/record.ts [app|shell]
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import { cloneSeed, dropDatabase, ensureTemplate } from "../../../scripts/database.ts"
import { ask, visit } from "./keys.ts"
import { type Recording, record, type Size } from "./terminal.ts"

const here = fileURLToPath(new URL("..", import.meta.url))
const program = fileURLToPath(new URL("../../../dist/postuisql", import.meta.url))
const out = join(here, "out")

/** The copies of the seed that are shown. The shop of the server is never opened. */
const databases: Record<string, string> = { app: "shop_demo", shell: "shop_demo_shell" }

/** The size of each terminal. The interface shows its whole sidebar from 34 rows. */
export const sizes: Record<string, Size> = {
  app: { columns: 132, rows: 36 },
  shell: { columns: 90, rows: 22 },
}

const scripts: Record<string, (terminal: Recording) => Promise<void>> = { app: visit, shell: ask }

if (!existsSync(program)) {
  throw new Error("There is no dist/postuisql. Run npm run build at the root of the repository.")
}
const wanted = process.argv.slice(2)
const names = wanted.length === 0 ? Object.keys(scripts) : wanted
mkdirSync(out, { recursive: true })
ensureTemplate()
for (const name of names) {
  await recordOne(name)
}

async function recordOne(name: string): Promise<void> {
  const script = scripts[name]
  const size = sizes[name]
  const database = databases[name]
  if (script === undefined || size === undefined || database === undefined) {
    throw new Error(`There is no recording "${name}". Choose one of: ${Object.keys(scripts)}.`)
  }
  dropDatabase(database)
  cloneSeed(database)
  // A home of its own, so that the files of the person who records are neither read nor shown.
  const home = mkdtempSync(join(tmpdir(), "postuisql-reveal-"))
  try {
    cpSync(join(here, "home"), home, { recursive: true })
    const project = join(home, "shop")
    cpSync(join(here, "project"), project, { recursive: true })
    const profiles = join(project, ".postuisql", "profiles.toml")
    const text = readFileSync(profiles, "utf8")
    writeFileSync(profiles, text.replaceAll('database = "shop"', `database = "${database}"`))
    mkdirSync(join(home, "bin"))
    cpSync(program, join(home, "bin", "postuisql"))
    chmodSync(join(home, "bin", "postuisql"), 0o755)
    const env = {
      HOME: home,
      PATH: `${join(home, "bin")}${delimiter}${process.env.PATH ?? ""}`,
      PGPASSWORD: "postuisql",
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      LANG: "en_US.UTF-8",
      BASH_SILENCE_DEPRECATION_WARNING: "1",
    }
    const prompt = join(home, "bashrc")
    writeFileSync(prompt, "PS1='\\[\\e[35m\\]❯\\[\\e[0m\\] '\n")
    const command =
      name === "app" ? ["postuisql"] : ["bash", "--noprofile", "--rcfile", prompt, "-i"]
    const terminal = record(command, { cwd: project, env, size })
    try {
      await script(terminal)
    } finally {
      terminal.stop()
      // The format of asciinema, version 2: `asciinema play` reads it too.
      const header = { version: 2, width: size.columns, height: size.rows }
      const lines = [header, ...terminal.events].map((line) => JSON.stringify(line))
      writeFileSync(join(out, `${name}.cast`), `${lines.join("\n")}\n`)
    }
    const seconds = terminal.events.at(-1)?.[0] ?? 0
    console.log(`out/${name}.cast: ${terminal.events.length} events in ${seconds.toFixed(1)} s`)
  } finally {
    rmSync(home, { recursive: true, force: true })
    dropDatabase(database)
  }
}
