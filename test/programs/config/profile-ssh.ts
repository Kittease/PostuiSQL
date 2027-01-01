// The key `ssh` in `profiles.toml`, and in the copies of a profile.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { writeConfigFile } from "../../../src/config/files.ts"
import { configLocations, systemEnvironment } from "../../../src/config/paths.ts"
import { createConfigService } from "../../../src/config/testing.ts"
import { activeProfile, targetOf, targetOnDatabase } from "../../../src/core/index.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "6: profiles.option.ssh must be an SSH server",
  "unchanged: true",
  '"readOnly":false,"channelBinding":"require","ssh":"bastion"}',
  '"readOnly":false,"engine":"mysql","allowCleartextPassword":true,"ssh":"ada@bastion:2222"}',
  "plain has ssh: false",
  'ssh = "[2001:db8::1]:22"',
]

export async function run(): Promise<void> {
  const { user, repo = "" } = configLocations(systemEnvironment())
  const file = join(repo, "profiles.toml")
  const lines = 'host = "db.internal"\ndatabase = "shop"\nuser = "ada"\n'
  const text = [
    `[profiles.plain]\n${lines}`,
    `[profiles.bound]\n${lines}channel_binding = "require"\nssh = "bastion" # ours\n`,
    `[profiles.clear]\n${lines}engine = "mysql"\nallow_cleartext_password = true\nssh = "ada@bastion:2222"\n`,
  ].join("\n")
  const { profiles } = createConfigService({ user, repo })

  writeConfigFile(file, `\n[profiles.option]\n${lines}ssh = "-oProxyCommand=id"\n`, "repo")
  for (const { line, message } of (await profiles.list()).problems) {
    console.log(`${line}: ${message.slice(message.indexOf("profiles.option"))}`)
  }

  writeConfigFile(file, text, "repo")
  const { value } = await profiles.list()
  for (const profile of value) {
    await profiles.save(profile)
    console.log(JSON.stringify(activeProfile(profile)))
    console.log(JSON.stringify(targetOnDatabase(targetOf(profile), "crm")))
    if (profile.name === "plain") {
      console.log(`plain has ssh: ${JSON.stringify(profile).includes("ssh")}`)
    }
  }
  console.log(`unchanged: ${readFileSync(file, "utf8") === text}`)

  const [plain] = value
  if (plain !== undefined) {
    const { scope, name, host, port, database, user: login } = plain
    const { sslMode, sslRootCert, readOnly } = plain
    await profiles.save({
      scope,
      name,
      host,
      port,
      database,
      user: login,
      sslMode,
      sslRootCert,
      readOnly,
      ssh: "[2001:db8::1]:22",
    })
  }
  console.log(readFileSync(file, "utf8"))
}
