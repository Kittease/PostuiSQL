// Compiles the app to a native executable: node scripts/build.ts [entry] [output]
//
// This calls scriptc directly because `tui build` does not accept --node-islands. Without
// that flag, a machine that has the libnode pack would silently build a binary needing Node.
import { spawnSync } from "node:child_process"
import { mkdirSync, rmSync } from "node:fs"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { describeCrash } from "./native-findings.ts"
import { binaryPath } from "./paths.ts"

const [entry = "src/main.ts", output = binaryPath] = process.argv.slice(2)
const scriptc = fileURLToPath(import.meta.resolve("scriptc/launcher.mjs"))

// A failed build must not leave an older executable behind for the smoke test to pass on.
rmSync(output, { force: true })
mkdirSync(dirname(output), { recursive: true })

const { status, error } = spawnSync(
  process.execPath,
  [scriptc, "build", entry, "-o", output, "--node-islands=off", "--strip", "--no-keep-llvm"],
  { stdio: "inherit" },
)
if (error) {
  console.error(`Could not start scriptc: ${error.message}. Run npm ci and try again.`)
}
const crash = describeCrash(status)
if (crash !== null) {
  console.error(crash)
}
process.exit(status ?? 1)
