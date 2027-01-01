// The key `channel_binding` in `profiles.toml`, in a URL and in the copies of a profile.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { configLocations, systemEnvironment } from "../../../src/config/paths.ts"
import { createProfileStore } from "../../../src/config/testing.ts"
import { activeProfile, type Profile, targetOf } from "../../../src/core/index.ts"
import { engineOfUrl } from "../../../src/engines/index.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  'channel_binding = "require"',
  '"sslMode":"prefer","sslRootCert":null,"readOnly":false,"channelBinding":"require"}',
  "connected with: require",
  "plain: false",
  "url: disable, form: disable",
  "url: undefined, form: undefined",
  '"channel_binding" must be one of prefer, require, disable, not "on"',
]

export async function run(): Promise<void> {
  const { user, repo = "" } = configLocations(systemEnvironment())
  const store = createProfileStore({ user, repo })
  const shop: Profile = {
    scope: "repo",
    name: "shop",
    host: "localhost",
    port: 5432,
    database: "shop",
    user: "ada",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly: false,
    channelBinding: "require",
  }
  await store.save(shop)
  console.log(readFileSync(join(repo, "profiles.toml"), "utf8"))
  for (const profile of (await store.list()).value) {
    console.log(JSON.stringify(targetOf(profile)))
    console.log(`connected with: ${activeProfile(profile).channelBinding}`)
  }
  const plain: Profile = {
    scope: "repo",
    name: "plain",
    host: "localhost",
    port: 5432,
    database: "shop",
    user: "ada",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly: false,
  }
  console.log(`plain: ${JSON.stringify(targetOf(plain)).includes("channelBinding")}`)
  for (const url of [
    "postgres://ada@db/shop?channel_binding=disable",
    "postgres://ada@db/shop",
    "postgres://ada@db/shop?channel_binding=on",
  ]) {
    const rules = engineOfUrl(url)?.profile
    try {
      const target = rules?.readUrl(url, {
        platform: "linux",
        env: {},
        homeDirectory: "/home/ada",
      }).target
      const fields = rules?.readUrlFields(url, "ada")
      console.log(`url: ${target?.channelBinding}, form: ${fields?.channelBinding}`)
    } catch (error) {
      console.log(error instanceof Error ? error.message : "")
    }
  }
}
