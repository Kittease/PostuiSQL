// Runs test files: node scripts/test.ts <pattern>...
//
// The same as node --test, with the limit of POSTUISQL_JOBS: see limits.ts. The files also share a
// directory, for what is made once in a run: see test/helpers/native-app.ts.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testArguments } from "./limits.ts"
import { runDirectoryVariable } from "./paths.ts"
import { type End, run } from "./run.ts"

async function runTests(): Promise<End> {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-run-"))
  try {
    return await run(process.execPath, testArguments(process.argv.slice(2)), {
      stdio: "inherit",
      env: { ...process.env, [runDirectoryVariable]: directory },
      forwardSignals: true,
    })
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10 })
  }
}

const { status, signal } = await runTests()
if (signal !== null) {
  process.kill(process.pid, signal)
} else {
  process.exitCode = status ?? 1
}
