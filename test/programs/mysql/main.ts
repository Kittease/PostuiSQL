// The spike of TSQL-148: runs one part against the server of SPIKE_PORT, with Node or natively.
import "../../helpers/whole-runtime.ts"
import { differences } from "./differences.ts"
import { readOnly } from "./read-only.ts"
import { wire } from "./wire.ts"

const [part] = process.argv.slice(2)
if (part === "wire") {
  await wire()
} else if (part === "differences") {
  await differences()
} else if (part === "read-only") {
  await readOnly()
} else {
  console.error("Give one of: wire, differences, read-only")
  process.exitCode = 2
}
