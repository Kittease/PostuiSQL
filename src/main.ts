import { version } from "./version.ts"

if (process.argv.includes("--version")) {
  console.log(version)
} else {
  console.log("PostuiSQL has no interface yet. Run it with --version to print its version.")
}
