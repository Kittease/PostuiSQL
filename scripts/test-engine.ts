// Runs the integration tests of one engine: npm run test:engine -- <engine>
//
// They are those of src/engines/<engine>/ and test/engines/<engine>/, on its own server, which
// `npm run db:up -- <engine>` starts. `npm run test:int` runs all those of PostgreSQL, these included.
import { testArguments } from "./limits.ts"
import { run } from "./run.ts"
import { serverOf } from "./servers.ts"

const [engine, ...rest] = process.argv.slice(2)
if (engine === undefined || rest.length > 0) {
  console.error("Usage: npm run test:engine -- <engine>")
  process.exit(2)
}
try {
  const server = serverOf(engine)
  server.clean()
  server.load()
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}
const files = `{src,test}/engines/${engine}/**/*.int.test.ts`
const { status, signal } = await run(process.execPath, testArguments([files]), {
  stdio: "inherit",
  forwardSignals: true,
})
if (signal !== null) {
  process.kill(process.pid, signal)
} else {
  process.exitCode = status ?? 1
}
