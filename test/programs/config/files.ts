// Saves files, with the rights of private ones.
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { writeConfigFile } from "../../../src/config/files.ts"
import { configLocations, systemEnvironment } from "../../../src/config/paths.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["true profiles.toml", "Could not save"]

export async function run(): Promise<void> {
  const { user } = configLocations(systemEnvironment())
  const text = "# Profiles\ntitle = 'é'\n"
  const file = join(user, "state", "profiles.toml")
  writeConfigFile(file, text, "user")
  writeConfigFile(file, `${text}more = 1\n`, "user")
  console.log(
    readFileSync(file, "utf8") === `${text}more = 1\n`,
    readdirSync(join(user, "state")).join(),
  )
  console.log((statSync(file).mode & 0o777).toString(8), (statSync(user).mode & 0o777).toString(8))

  try {
    writeConfigFile(join(file, "below-a-file"), "", "user")
  } catch (error) {
    console.log(error instanceof Error && error.message)
  }
}
