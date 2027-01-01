// Profiles whose database is a file: where their path leads, how it is written, and what a URL or a
// word of the command line names.
import { readFileSync, realpathSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { writeConfigFile } from "../../../src/config/files.ts"
import {
  configDirectoryName,
  configLocations,
  pathFromRepository,
  systemEnvironment,
} from "../../../src/config/paths.ts"
import { createProfileStore } from "../../../src/config/testing.ts"
import { fileProfile, targetOf } from "../../../src/core/index.ts"
import { engineOfUrl, hasPassword, isFile, urlRule } from "../../../src/engines/index.ts"
import { pathOfUrl } from "../../../src/engines/sqlite/profile-rules.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "same file: true",
  "unchanged: true",
  'path = "../data/notes é 漢 #2 50%.db"',
  'path = "../notes é 漢 #3.db"',
  "profiles: first, second, third",
  "file: true, password: false",
  "sqlite: my notes é #1 50%20.db",
  "sqlite: C:/data/a.db",
  "sqlite: The URL names no file.",
  "A connection URL must start with postgres://, postgresql://, mariadb:// or mysql://.",
  "on Windows: ../data/é 漢.db",
  "on Windows: null",
]

export async function run(): Promise<void> {
  const { user, repo = "" } = configLocations(systemEnvironment())
  const file = join(repo, "profiles.toml")
  const text = `[profiles.first]\nengine = "sqlite"\npath = "../my notes é 漢 #1 50%.db" # ours\n`
  writeConfigFile(file, text, "repo")
  const store = createProfileStore({ user, repo })
  const [first] = (await store.list()).value
  if (first === undefined) {
    throw new Error("The profile was not read.")
  }
  console.log(`same file: ${first.database === join(repo, "..", "my notes é 漢 #1 50%.db")}`)
  await store.save(first)
  console.log(`unchanged: ${readFileSync(file, "utf8") === text}`)
  // On the Windows machines of GitHub, the repository has a short name: `C:\Users\RUNNER~1\...`.
  const project = realpathSync.native(join(repo, ".."))
  const path = join(project, "data", "notes é 漢 #2 50%.db")
  await store.create(fileProfile({ scope: "repo", name: "second" }, "sqlite", path, true))
  // The same on any system: the repository is opened through a link.
  symlinkSync(project, join(project, "..", "link"), "junction")
  const linked = createProfileStore({
    user,
    repo: join(project, "..", "link", configDirectoryName),
  })
  const third = join(project, "notes é 漢 #3.db")
  await linked.create(fileProfile({ scope: "repo", name: "third" }, "sqlite", third, false))
  console.log(readFileSync(file, "utf8"))
  const { value, problems } = await store.list()
  console.log(`profiles: ${value.map(({ name }) => name).join(", ")}`)
  console.log(`problems: ${problems.length}`)
  const target = targetOf(first)
  console.log(`file: ${isFile(target)}, password: ${hasPassword(target)}`)
  for (const url of ["sqlite:my notes é #1 50%20.db", "sqlite:///C:/data/a.db", "sqlite:"]) {
    try {
      console.log(`${engineOfUrl(url)?.id}: ${pathOfUrl(url, "win32")}`)
    } catch (error) {
      console.log(`${engineOfUrl(url)?.id}: ${error instanceof Error ? error.message : error}`)
    }
  }
  console.log(urlRule())
  // The rules of Windows, on any system.
  const windows = {
    ...systemEnvironment(),
    platform: "win32" as const,
    realPath: (place: string) => place.replace("RUNNER~1", "runneradmin"),
  }
  const shop = "C:\\Users\\RUNNER~1\\shop\\.postuisql"
  for (const place of ["C:\\Users\\runneradmin\\shop\\data\\é 漢.db", "D:\\a.db"]) {
    console.log(`on Windows: ${pathFromRepository(windows, shop, place)}`)
  }
}
