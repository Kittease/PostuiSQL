// Compiles the app to a native executable: node scripts/build.ts [entry] [output]
//
// This calls scriptc directly because `tui build` does not accept --node-islands. Without
// that flag, a machine that has the libnode pack would silently build a binary needing Node.
import { mkdirSync, rmSync } from "node:fs"
import { dirname } from "node:path"
import { nativeCallOptions } from "./native-calls.ts"
import { describeCrash } from "./native-findings.ts"
import { binaryPath } from "./paths.ts"
import { runScriptc } from "./scriptc.ts"
import { buildWithShortNames } from "./source-names.ts"
import { isApp, withUsage } from "./usage.ts"

const [entry = "src/main.ts", output = binaryPath] = process.argv.slice(2)

// A failed build must not leave an older executable behind for the smoke test to pass on.
rmSync(output, { force: true })
mkdirSync(dirname(output), { recursive: true })

let status: number | null = null
try {
  // The entry of what measures the app is another file: see usage.ts.
  const { entry: compiled, options: usage } = withUsage(entry)
  const options = ["--node-islands=off", ...nativeCallOptions(entry)]
  const executableOptions = ["--strip", "--no-keep-llvm", ...usage]
  // Only what is given to users, or measured for them, is worth a build in two halves.
  const end = isApp(entry)
    ? await buildWithShortNames(compiled, output, options, executableOptions)
    : await runScriptc(
        ["build", compiled, "-o", output, ...options, ...executableOptions],
        "inherit",
      )
  status = end.status
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
}
const crash = describeCrash(status)
if (crash !== null) {
  console.error(crash)
}
process.exit(status ?? 1)
