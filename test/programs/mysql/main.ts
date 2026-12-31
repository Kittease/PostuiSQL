// The spike of TSQL-148: runs one part against the server of SPIKE_PORT, with Node or natively.
import "../../helpers/whole-runtime.ts"
import { differences } from "./differences.ts"
import { wire } from "./wire.ts"

const [part] = process.argv.slice(2)
if (part === "wire") {
  await wire()
} else if (part === "differences") {
  await differences()
} else {
  console.error("Give one of: wire, differences")
  process.exitCode = 2
}
