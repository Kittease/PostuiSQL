// Runs test files: node scripts/test.ts <pattern>...
//
// The same as node --test, with the limit of POSTUISQL_JOBS: see limits.ts.
import { testArguments } from "./limits.ts"
import { run } from "./run.ts"

const { status, signal } = await run(process.execPath, testArguments(process.argv.slice(2)), {
  stdio: "inherit",
  forwardSignals: true,
})
if (signal !== null) {
  process.kill(process.pid, signal)
} else {
  process.exitCode = status ?? 1
}
