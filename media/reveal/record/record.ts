// Records the real program on a copy of the seed: node record/record.ts
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { cloneSeed, dropDatabase, ensureTemplate } from "../../../scripts/database.ts"
import { visit } from "./keys.ts"
import { record, type Size } from "./terminal.ts"

const here = fileURLToPath(new URL("..", import.meta.url))
const program = fileURLToPath(new URL("../../../dist/postuisql", import.meta.url))
const out = join(here, "out")

/** The copy of the seed that is shown. The shop of the server is never opened. */
const database = "shop_demo"

/** The size of the terminal. The interface shows its whole sidebar from 34 rows. */
const size: Size = { columns: 132, rows: 36 }

if (!existsSync(program)) {
  throw new Error("There is no dist/postuisql. Run npm run build at the root of the repository.")
}
mkdirSync(out, { recursive: true })
ensureTemplate()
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
  const env = {
    HOME: home,
    PATH: process.env.PATH ?? "",
    PGPASSWORD: "postuisql",
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    LANG: "en_US.UTF-8",
  }
  const terminal = record([program], { cwd: project, env, size })
  try {
    await visit(terminal)
  } finally {
    terminal.stop()
    // The format of asciinema, version 2: `asciinema play` reads it too.
    const header = { version: 2, width: size.columns, height: size.rows }
    const lines = [header, ...terminal.events].map((line) => JSON.stringify(line))
    writeFileSync(join(out, "app.cast"), `${lines.join("\n")}\n`)
  }
  const seconds = terminal.events.at(-1)?.[0] ?? 0
  console.log(`out/app.cast: ${terminal.events.length} events in ${seconds.toFixed(1)} s`)
} finally {
  rmSync(home, { recursive: true, force: true })
  dropDatabase(database)
}
