// Profiles that name their engine, and the copies of a profile that has one.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { writeConfigFile } from "../../../src/config/files.ts"
import { configLocations, systemEnvironment } from "../../../src/config/paths.ts"
import { createProfileStore } from "../../../src/config/testing.ts"
import { activeProfile, type Profile, targetOf } from "../../../src/core/index.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "loaded: shop",
  "5: profiles.other.engine is not an engine",
  "unchanged: true",
  "engine in memory: false",
  '"readOnly":true,"engine":"other"}',
]

export async function run(): Promise<void> {
  const { user, repo = "" } = configLocations(systemEnvironment())
  const file = join(repo, "profiles.toml")
  const lines = 'host = "localhost"\ndatabase = "shop"\nuser = "ada"\n'
  const text = `[profiles.other]\n${lines}engine = "oracle"\n\n[profiles.shop]\n${lines}engine = "postgresql" # ours\n`
  writeConfigFile(file, text, "repo")
  const store = createProfileStore({ user, repo })
  const { value, problems } = await store.list()
  console.log(`loaded: ${value.map(({ name }) => name).join(", ")}`)
  for (const { line, message } of problems) {
    console.log(`${line}: ${message.slice(message.indexOf("profiles.other"))}`)
  }
  for (const profile of value) {
    await store.save(profile)
    console.log(`engine in memory: ${JSON.stringify(profile).includes("engine")}`)
  }
  console.log(`unchanged: ${readFileSync(file, "utf8") === text}`)
  const other: Profile = {
    scope: "repo",
    name: "other",
    host: "localhost",
    port: 1,
    database: "shop",
    user: "ada",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly: true,
    engine: "other",
  }
  console.log(JSON.stringify(targetOf(other)))
  console.log(JSON.stringify(activeProfile(other)))
}
