// A SQLite file whose name has accents, in a folder that has some too, found and opened as the app does
// it: from a word of the command line, a URL, a saved profile and `DATABASE_URL`. On Windows, scriptc
// 0.6.0 gives many functions of `node:fs` a wrong name for such a path: see `src/config/disk.ts`.
import { mkdirSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { systemEnvFiles } from "../../../src/config/database-url.ts"
import { makeFolder, writeNewFile } from "../../../src/config/disk.ts"
import { writeConfigFile } from "../../../src/config/files.ts"
import { configLocations, systemEnvironment } from "../../../src/config/paths.ts"
import { createConfigService } from "../../../src/config/testing.ts"
import { type ConnectionTarget, targetOf } from "../../../src/core/index.ts"
import { createConnectionService } from "../../../src/engines/sqlite/service.ts"
import { offerOf, startOf } from "../../../src/launch.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "created: shop é 漢 #1 50%.db",
  "word: first é 漢",
  "whole path: first é 漢",
  "url: first é 漢",
  "profile: first é 漢",
  ".env: first é 漢",
  "DATABASE_URL: first é 漢",
  "missing: There is no profile",
  "files: shop é 漢 #1 50%.db",
]

const name = "shop é 漢 #1 50%.db"

/** Runs a statement on a file, and gives the last value of its first row. */
async function ask(target: ConnectionTarget, sql: string): Promise<string> {
  const connection = await createConnectionService().connect(target, null)
  try {
    const results = await connection.query(sql)
    return results.at(-1)?.rows[0]?.at(-1) ?? "nothing"
  } finally {
    await connection.close()
  }
}

async function step(label: string, work: () => Promise<string>): Promise<void> {
  try {
    console.log(`${label}: ${await work()}`)
  } catch (error) {
    console.log(`${label}: ${error instanceof Error ? error.message : "failed"}`)
  }
}

export async function run(): Promise<void> {
  const system = systemEnvironment()
  const locations = configLocations(system)
  const config = createConfigService(locations)
  const folder = join(system.cwd, "données 漢")
  const file = join(folder, name)
  makeFolder(folder, 0o700)
  // Empty, which is also a database. Once it has a table, its first bytes are read to know it.
  writeNewFile(file, "", 0o600)
  const profile = `[profiles.notes]\nengine = "sqlite"\npath = "../données 漢/${name}"\n`
  writeConfigFile(join(locations.repo ?? "", "profiles.toml"), profile, "repo")

  const open = async (word: string, sql: string) => {
    const start = await startOf(word, config, async (line) => console.log(line))
    return ask(start.kind === "server" ? start.server.target : targetOf(start.profile), sql)
  }
  const read = "SELECT title FROM notes"
  const word = `données 漢/${name}`
  await step("created", async () => {
    await open(word, "CREATE TABLE notes (title TEXT); INSERT INTO notes VALUES ('first é 漢')")
    return readdirSync(folder).join(", ")
  })
  await step("word", () => open(word, read))
  await step("whole path", () => open(file, read))
  await step("url", () => open(`sqlite:${file}`, read))
  await step("profile", () => open("notes", read))

  const offered = async (start: string) => {
    const { temporary, problem } = await offerOf(systemEnvironment(), systemEnvFiles(), start)
    return temporary === null ? (problem ?? "no offer") : ask(temporary.server.target, read)
  }
  delete process.env.DATABASE_URL
  mkdirSync("api")
  writeNewFile("api/.env", `DATABASE_URL="sqlite:../${word}"\n`, 0o600)
  await step(".env", () => offered("api"))
  process.env.DATABASE_URL = `sqlite:${word}`
  await step("DATABASE_URL", () => offered("."))

  await step("missing", () => open("données 漢/é.db", read))
  // Nothing was created beside it, under a name read wrong.
  await step("files", async () => readdirSync(folder).join(", "))
}
