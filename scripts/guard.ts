// Refuses an executable that is worse than v0.1.0 for PostgreSQL users: npm run guard [-- <option>]
//
//   --no-build               measure the executables of the last run
//   --app <path>             measure this executable of PostuiSQL, without building
//   --bench <path>           and this one of test/programs/bench.ts
//   --only <id>[,<id>]       only these measures
//   --rounds <n>             measure n times, and up to 2 n times more what seems worse: 5 unless given
//   --reference <path>       read or write the reference there, instead of in test/guard/speed.json
//   --record                 build v0.1.0, measure it, and write it as the reference of this machine
//
// It needs the development server (npm run db:up) and only reads the `shop` database. Times mean
// something on the machine of the reference only: elsewhere it ends with status 2. It ends with
// status 1 when a measure is worse than the reference by more than its tolerance, and names it.
import { spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { availableParallelism, cpus, loadavg, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { quantile } from "./bench-report.ts"
import {
  type Comparison,
  compare,
  comparisonTable,
  isWorse,
  type Reference,
  scaleOf,
} from "./guard-report.ts"
import {
  cannotMeasure,
  type Measurement,
  measurements,
  type Programs,
  withStage,
} from "./measures.ts"
import { benchBinaryPath, binaryPath } from "./paths.ts"
import { extractTag } from "./tag.ts"

/** The version whose users must not get something worse. */
const tag = "v0.1.0"

const root = fileURLToPath(new URL("..", import.meta.url))

/** The measures that are nearly the same each time, and take long: once in five rounds is enough. */
const steady = new Set(["size", "rest", "memory"])

/** What times depend on. */
export function machineName(): string {
  const [processor] = cpus()
  return `${processor?.model ?? "unknown"}, ${availableParallelism()} processors, ${process.platform} ${process.arch}`
}

/**
 * The time of a piece of work that never changes, in milliseconds: what the machine gives to one
 * program while others run.
 */
function yardstick(): number {
  const times = Array.from({ length: 9 }, () => {
    const start = performance.now()
    const counts = new Map<string, number>()
    for (let index = 0; index < 60_000; index++) {
      const key = `key ${index % 5000}`
      counts.set(key, (counts.get(key) ?? 0) + index)
    }
    return performance.now() - start
  })
  return quantile(times, 0.5)
}

/** The best round of each measure, and of the yardstick. */
interface Results {
  yardstick: number
  readonly values: Map<string, number>
}

async function measure(
  programs: Programs,
  chosen: readonly Measurement[],
  count: number,
  results: Results,
): Promise<void> {
  await withStage(programs, async (stage) => {
    for (let round = 0; round < count; round++) {
      results.yardstick = Math.min(results.yardstick, yardstick())
      for (const { id, run } of chosen) {
        if (round % 5 > 0 && steady.has(id)) {
          continue
        }
        const middle = quantile(await run(stage), 0.5)
        results.values.set(id, Math.min(results.values.get(id) ?? Number.POSITIVE_INFINITY, middle))
      }
    }
  })
}

function build(directory: string, entry: string, output: string): void {
  const { status } = spawnSync(process.execPath, ["scripts/build.ts", entry, output], {
    cwd: directory,
    stdio: ["ignore", "ignore", "inherit"],
  })
  if (status !== 0) {
    throw new Error(`${entry} does not build. See the errors above.`)
  }
}

function buildIn(directory: string): Programs {
  build(directory, "src/main.ts", binaryPath)
  build(directory, "test/programs/bench.ts", benchBinaryPath)
  return { app: resolve(directory, binaryPath), bench: resolve(directory, benchBinaryPath) }
}

function readReferences(file: string): Reference[] {
  const { machines }: { machines: Reference[] } = JSON.parse(readFileSync(file, "utf8"))
  return machines
}

/** Measures v0.1.0 with the scenarios of this checkout. */
async function record(file: string, rounds: number): Promise<number> {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-guard-"))
  try {
    const tree = join(directory, "tree")
    extractTag(tag, tree)
    symlinkSync(join(root, "node_modules"), join(tree, "node_modules"), "dir")
    const program = join("test", "programs", "bench.ts")
    cpSync(join(root, program), join(tree, program))
    spawnSync(process.execPath, ["scripts/generate.ts"], { cwd: tree, stdio: "inherit" })
    const results: Results = { yardstick: Number.POSITIVE_INFINITY, values: new Map() }
    await measure(buildIn(tree), measurements, rounds, results)
    const round = (value: number) => Number(value.toFixed(3))
    const reference: Reference = {
      tag,
      machine: machineName(),
      date: new Date().toISOString().slice(0, 10),
      yardstick: round(results.yardstick),
      values: Object.fromEntries([...results.values].map(([id, value]) => [id, round(value)])),
    }
    const others = readReferences(file).filter(({ machine }) => machine !== reference.machine)
    writeFileSync(file, `${JSON.stringify({ machines: [...others, reference] }, null, 2)}\n`)
    console.log(`Recorded ${tag} on ${reference.machine}.`)
    return 0
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** The best of `rounds` counts, because a busy machine only adds time. */
async function guard(
  reference: Reference,
  programs: Programs,
  chosen: readonly Measurement[],
  rounds: number,
): Promise<number> {
  const results: Results = { yardstick: Number.POSITIVE_INFINITY, values: new Map() }
  const compared = (): Comparison[] =>
    chosen.map((measurement) =>
      compare(
        measurement,
        results.values.get(measurement.id) ?? Number.NaN,
        reference,
        scaleOf(results.yardstick, reference),
      ),
    )
  await measure(programs, chosen, rounds, results)
  for (let round = 0; round < rounds * 2; round++) {
    // Noise never doubles a limit: such a measure is not worth the wait.
    const doubtful = compared().filter((one) => isWorse(one) && one.value <= one.limit * 2)
    const worse = new Set(doubtful.map(({ id }) => id))
    if (worse.size === 0) {
      break
    }
    // Something else may have used the machine. What really got slower stays so.
    await measure(
      programs,
      chosen.filter(({ id }) => worse.has(id)),
      1,
      results,
    )
  }
  const comparisons = compared()
  console.log(comparisonTable(comparisons, tag))
  const scale = scaleOf(results.yardstick, reference)
  const load = (loadavg()[0] ?? 0).toFixed(0)
  console.log(
    `\nLoad ${load} on ${availableParallelism()} processors: times may be ${scale.toFixed(2)} times longer than on ${reference.date}.`,
  )
  const worse = comparisons.filter(isWorse)
  if (worse.length > 0) {
    const names = worse.map(({ name }) => name).join(", ")
    console.error(`\nWorse than ${tag} for PostgreSQL users: ${names}.`)
    console.error('docs/spec.md, "Other engines", says what to do.')
    return 1
  }
  return 0
}

async function main(): Promise<number> {
  const { values: options } = parseArgs({
    options: {
      "no-build": { type: "boolean" },
      app: { type: "string" },
      bench: { type: "string" },
      only: { type: "string" },
      rounds: { type: "string", default: "5" },
      reference: { type: "string", default: join(root, "test", "guard", "speed.json") },
      record: { type: "boolean" },
    },
  })
  const reason = cannotMeasure()
  if (reason !== null) {
    console.error(reason)
    return 2
  }
  if (!/^[1-9]\d*$/.test(options.rounds)) {
    console.error(`--rounds is "${options.rounds}". Give a whole number from 1.`)
    return 2
  }
  const rounds = Number(options.rounds)
  const file = resolve(options.reference)
  if (options.record === true) {
    return record(file, rounds * 3)
  }
  const only = options.only?.split(",")
  const chosen = measurements.filter(({ id }) => only === undefined || only.includes(id))
  if (chosen.length === 0) {
    const ids = measurements.map(({ id }) => id).join(", ")
    console.error(`--only takes some of: ${ids}.`)
    return 2
  }
  const machine = machineName()
  const reference = readReferences(file).find((known) => known.machine === machine)
  if (reference === undefined) {
    console.error(
      `${tag} was not measured on this machine (${machine}), and times cannot be compared with those of another one. Run npm run guard -- --record first, while the machine does little else.`,
    )
    return 2
  }
  const built: Programs =
    options["no-build"] === true || options.app !== undefined
      ? {
          app: resolve(options.app ?? binaryPath),
          bench: resolve(options.bench ?? benchBinaryPath),
        }
      : buildIn(".")
  return guard(reference, built, chosen, rounds)
}

if (import.meta.main) {
  process.exitCode = await main()
}
