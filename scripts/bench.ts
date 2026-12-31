// Measures the native executable against the budgets of docs/spec.md: npm run bench [-- <option>...]
//
//   --no-build      measure the executables of the last run
//   --step <n>      read one window of rows in n when the large table is scanned: 25 unless given
//
// It needs the development server (npm run db:up) and only reads the `shop` database. A machine
// that is busy gives longer times: the fastest ones are then the closest to the truth. It ends with
// status 1 when a budget is missed. `npm run guard` compares the same measures with v0.1.0.
import { spawnSync } from "node:child_process"
import { availableParallelism, loadavg } from "node:os"
import { parseArgs } from "node:util"
import { isMet, type Measure, reportOf } from "./bench-report.ts"
import { cannotMeasure, measurements, withStage } from "./measures.ts"
import { addedBenchBinaryPath, benchBinaryPath, binaryPath } from "./paths.ts"

const { values: options } = parseArgs({
  options: { "no-build": { type: "boolean" }, step: { type: "string", default: "25" } },
})
if (!/^[1-9]\d*$/.test(options.step)) {
  throw new Error(`--step is "${options.step}". Give a whole number from 1.`)
}

function build(entry: string, output: string): void {
  const { status } = spawnSync(process.execPath, ["scripts/build.ts", entry, output], {
    stdio: "inherit",
  })
  if (status !== 0) {
    throw new Error(`${entry} does not build. See the errors above.`)
  }
}

const reason = cannotMeasure()
if (reason !== null) {
  throw new Error(reason)
}
if (options["no-build"] !== true) {
  build("src/main.ts", binaryPath)
  build("test/programs/bench.ts", benchBinaryPath)
  build("test/programs/bench-added.ts", addedBenchBinaryPath)
}
const measures: Measure[] = []
await withStage(
  { app: binaryPath, bench: benchBinaryPath, added: addedBenchBinaryPath },
  async (stage) => {
    for (const { name, budget, run } of measurements) {
      measures.push({ name, budget, values: await run(stage) })
    }
  },
  Number(options.step),
)
console.log(reportOf(measures))
const [load = 0] = loadavg()
console.log(`\nLoad ${load.toFixed(0)} on ${availableParallelism()} processors.`)
process.exitCode = measures.every(isMet) ? 0 : 1
