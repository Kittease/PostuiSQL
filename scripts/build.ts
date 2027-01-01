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
import { withUsage } from "./usage.ts"

const [entry = "src/main.ts", output = binaryPath] = process.argv.slice(2)

// A failed build must not leave an older executable behind for the smoke test to pass on.
rmSync(output, { force: true })
mkdirSync(dirname(output), { recursive: true })

let status: number | null = null
try {
  // The entry of what measures the app is another file: see usage.ts.
  const { entry: compiled, options } = withUsage(entry)
  const args = ["build", compiled, "-o", output, "--node-islands=off", "--strip", "--no-keep-llvm"]
  args.push(...options, ...nativeCallOptions(entry))
  status = (await runScriptc(args, "inherit")).status
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
}
const crash = describeCrash(status)
if (crash !== null) {
  console.error(crash)
}
process.exit(status ?? 1)
