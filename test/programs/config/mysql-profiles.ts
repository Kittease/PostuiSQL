// Profiles and URLs of MySQL and MariaDB: the file keeps the consent to send a password as it is, and a
// URL gives a server of the right engine.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { configLocations, systemEnvironment } from "../../../src/config/paths.ts"
import { createProfileStore } from "../../../src/config/testing.ts"
import { activeProfile, type Profile, targetOf } from "../../../src/core/index.ts"
import { engineOfUrl } from "../../../src/engines/index.ts"
import { passwordIn } from "../../../src/engines/mysql/create-driver.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "allow_cleartext_password = true",
  "connected with consent: true",
  'mysql: {"host":"é.internal","port":3306,"database":"my shop","user":"b@b","sslMode":"verify-full","sslRootCert":"/ca.pem","readOnly":false,"engine":"mysql"} p@ss 5000',
  '"engine":"mariadb","allowCleartextPassword":true} null undefined',
  "names no database",
  '"sslmod" is not supported',
  "MySQL 8.4.13",
  "MariaDB 11.8.10",
  "password: a environment, null",
]

export async function run(): Promise<void> {
  const { user, repo = "" } = configLocations(systemEnvironment())
  const store = createProfileStore({ user, repo })
  const shop: Profile = {
    scope: "repo",
    name: "shop",
    host: "localhost",
    port: 3306,
    database: "shop",
    user: "ada",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly: false,
    engine: "mysql",
    allowCleartextPassword: true,
  }
  await store.save(shop)
  await store.rename({ scope: "repo", name: "shop" }, "crm")
  console.log(readFileSync(join(repo, "profiles.toml"), "utf8"))
  for (const profile of (await store.list()).value) {
    console.log(JSON.stringify(targetOf(profile)))
    console.log(`connected with consent: ${activeProfile(profile).allowCleartextPassword === true}`)
  }
  const option = "allow_cleartext_password"
  for (const url of [
    "mysql://b%40b:p%40ss@é.internal/my%20shop?ssl-mode=VERIFY_IDENTITY&ssl-ca=/ca.pem&connect_timeout=5",
    `MariaDB://ada@[::1]:3307/shop?${option}=true&charset=utf8mb4`,
    "mysql://ada:hunter2@db",
    "mysql://ada:hunter2@db/shop?sslmod=require",
  ]) {
    const engine = engineOfUrl(url)
    try {
      const server = engine?.profile.readUrl(url)
      const { timeoutMs } = server?.options ?? {}
      console.log(
        `${engine?.id}: ${JSON.stringify(server?.target)} ${server?.password?.reveal() ?? "null"} ${timeoutMs}`,
      )
      console.log(JSON.stringify(server?.warnings))
    } catch (error) {
      console.log(error instanceof Error ? error.message : "")
    }
  }
  for (const [url, version] of [
    ["mysql://ada@db/shop", "8.4.13"],
    ["mariadb://ada@db/shop", "11.8.10-MariaDB-ubu2404"],
  ] as const) {
    const engine = engineOfUrl(url)
    console.log(engine?.describeServer({ version, versionNumber: 0, encrypted: true }))
  }
  const found = passwordIn({ MYSQL_PWD: "a" })
  console.log(`password: ${found?.password} ${found?.source}, ${passwordIn({ MYSQL_PWD: "" })}`)
}
