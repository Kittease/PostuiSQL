// Keeps profiles in the files of both scopes, with mistakes.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { writeConfigFile } from "../../../src/config/files.ts"
import { configLocations, systemEnvironment } from "../../../src/config/paths.ts"
import { createProfileStore } from "../../../src/config/profiles.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["my replica"]

export async function run(): Promise<void> {
  const { user, repo = "" } = configLocations(systemEnvironment())
  const profileStore = createProfileStore({ user, repo })
  const shop = {
    scope: "repo" as const,
    name: "shop",
    host: "localhost",
    port: 5432,
    database: "shop",
    user: "postgres",
    sslMode: "prefer" as const,
    sslRootCert: null,
    readOnly: false,
  }
  const saved = await profileStore.save({ ...shop, password: "typed" })
  console.log(JSON.stringify(saved))
  await profileStore.save({ ...shop, scope: "user", port: 6543 })
  await profileStore.save({ ...shop, name: "old", sslRootCert: "ca.pem" })
  await profileStore.rename({ scope: "repo", name: "old" }, "my replica")
  await profileStore.save({ ...shop, name: "gone" })
  await profileStore.save({
    ...shop,
    name: "checked",
    sslMode: "verify-full",
    sslRootCert: "system",
  })
  await profileStore.remove({ scope: "repo", name: "gone" })
  const profilesFile = join(repo, "profiles.toml")
  const profilesText = readFileSync(profilesFile, "utf8")
  console.log(profilesText)
  console.log(JSON.stringify(await profileStore.list()))
  const refused =
    '[profiles.shop]\nhost = "a,b"\npassword = "x"\n[profiles.constructor]\nport = 0\n'
  for (const content of [refused, "[profiles.shop]\npassword = typed\n", "[profiles.shop"]) {
    writeConfigFile(profilesFile, content, "repo")
    console.log(JSON.stringify(await profileStore.list()))
  }
  try {
    await profileStore.save({ ...shop, scope: "user", name: "a/b", port: 0 })
  } catch (error) {
    console.log(error instanceof Error && error.message)
  }
}
