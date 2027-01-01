// Runs the integration tests of one engine: npm run test:engine -- <engine>
//
// They are those of src/engines/<engine>/ and test/engines/<engine>/, on its own server, which
// `npm run db:up -- <engine>` starts. `npm run test:int` runs all those of PostgreSQL, these included.
//
// When some of them need the servers of login-servers.ts, those are started once for the whole run.
import { globSync, readFileSync } from "node:fs"
import { testArguments } from "./limits.ts"
import { type Keeper, keeperVariable, startKeeper } from "./login-servers.ts"
import { run } from "./run.ts"
import { serverOf } from "./servers.ts"

const [engine, ...rest] = process.argv.slice(2)
if (engine === undefined || rest.length > 0) {
  console.error("Usage: npm run test:engine -- <engine>")
  process.exit(2)
}
const files = `{src,test}/engines/${engine}/**/*.int.test.ts`
let keeper: Keeper | null = null
try {
  const server = serverOf(engine)
  server.clean()
  server.load()
  if (globSync(files).some((file) => /\/login-servers\.ts"/.test(readFileSync(file, "utf8")))) {
    keeper = await startKeeper()
  }
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}
const env = keeper === null ? {} : { [keeperVariable]: String(keeper.port) }
const { status, signal } = await run(process.execPath, testArguments([files]), {
  stdio: "inherit",
  env: { ...process.env, ...env },
  forwardSignals: true,
})
await keeper?.stop()
if (signal !== null) {
  process.kill(process.pid, signal)
} else {
  process.exitCode = status ?? 1
}
