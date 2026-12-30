// A program for secrets.test.ts: uses the secret store on every platform and prints the result.
// With `--real <service>` it uses the keychain of this system instead of the fakes.

import { runTool, type ToolRunner } from "../../src/config/run-tool.ts"
import { createSecretStore, SecretStoreError } from "../../src/config/secrets.ts"
import type { ConnectionTarget } from "../../src/core/index.ts"
import { resolveParams, type System } from "../../src/pg/params.ts"
import { readPgpass } from "../../src/pg/pgpass.ts"
import { Secret } from "../../src/pg/secret.ts"
import { fakePowerShell, fakeSecretTool, fakeSecurity } from "../helpers/fake-keychains.ts"

const secret = 'p"q\\r é✓'
const system: System = {
  platform: "linux",
  env: { PGSSLMODE: "require" },
  homeDirectory: "/no/such/home",
  userName: "ada",
}

async function roundTrip(platform: string, run: ToolRunner, service: string): Promise<void> {
  const env = { ...process.env, PGPASSWORD: "from environment" }
  const pgpass = async (wanted: ConnectionTarget) =>
    readPgpass(wanted, system).password?.reveal() ?? null
  const store = createSecretStore({ repository: "/work/a", platform, run, service, env, pgpass })
  const key = { scope: "repo" as const, name: 'shop "é"' }
  const target: ConnectionTarget = resolveParams({ explicit: { database: "shop" } }, system)
  console.log(platform, JSON.stringify(await store.status()))
  await store.set(key, secret)
  const saved = await store.find(target, key)
  console.log(platform, saved?.source, saved?.password === secret)
  await store.remove(key)
  const removed = await store.find(target, key)
  console.log(platform, removed?.source)
}

console.log(JSON.stringify(resolveParams({ explicit: { password: new Secret(secret) } }, system)))

const [mode, value = ""] = process.argv.slice(2)
if (mode === "--real") {
  await roundTrip(process.platform, (command, args, input) => runTool(command, args, input), value)
} else {
  await roundTrip("darwin", fakeSecurity().run, "PostuiSQL")
  await roundTrip("linux", fakeSecretTool().run, "PostuiSQL")
  await roundTrip("win32", fakePowerShell().run, "PostuiSQL")

  // The real runner, on the Node executable given as argument.
  const echo = "process.stdin.pipe(process.stdout)"
  console.log(JSON.stringify(await runTool(value, ["-e", echo], secret)))
  const missing: ToolRunner = (_command, args, input) => runTool("postuisql-no-tool", args, input)
  try {
    const pgpass = async () => null
    const store = createSecretStore({ repository: null, platform: "linux", run: missing, pgpass })
    await store.get({ scope: "user", name: "shop" })
  } catch (error) {
    console.log(error instanceof SecretStoreError && error.failure, String(error))
  }
}
