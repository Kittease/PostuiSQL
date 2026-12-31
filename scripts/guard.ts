// Refuses an executable that is worse than v0.1.0 for PostgreSQL users: npm run guard [-- <option>]
//
//   --no-build               measure the executables of the last run
//   --app <path>             measure this executable of PostuiSQL, without building
//   --bench <path>           and this one of test/programs/bench.ts
//   --old-app <path>         the same two executables for v0.1.0, instead of building them
//   --old-bench <path>
//   --only <id>[,<id>]       only these measures
//   --rounds <n>             measure n times, and up to 2 n times more what seems worse: 5 unless given
//   --reference <path>       read or write the reference there, instead of in test/guard/speed.json
//   --record                 build v0.1.0, measure it, and write it as the reference of this machine
//
// It needs the development server (npm run db:up) and only reads the `shop` database. Times mean
// something on the machine of the reference only: elsewhere it ends with status 2. It ends with
// status 1 when a measure is worse than the reference by more than its tolerance, and names it.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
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
/** What v0.1.0 has too. */
const guarded = measurements.filter(({ added }) => added !== true)

/** What times depend on. */
export function machineName(): string {
  const [processor] = cpus()
  return `${processor?.model ?? "unknown"}, ${availableParallelism()} processors, ${process.platform} ${process.arch}`
}

/** The best round of each measure. */
type Results = Map<string, number>

async function measure(
  programs: Programs,
  chosen: readonly Measurement[],
  rounds: number,
  results: Results = new Map(),
): Promise<Results> {
  await withStage(programs, async (stage) => {
    for (let round = 0; round < rounds; round++) {
      for (const { id, run } of chosen) {
        if (round % 5 > 0 && steady.has(id)) {
          continue
        }
        const middle = quantile(await run(stage), 0.5)
        results.set(id, Math.min(results.get(id) ?? Number.POSITIVE_INFINITY, middle))
      }
    }
  })
  return results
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

/** Builds v0.1.0 with the scenarios of this checkout, unless that is already done. */
function buildReference(): Programs {
  const sources = ["bench.ts", "bench-session.ts"].map((name) => join("test", "programs", name))
  // What the executables depend on, beyond the tag.
  const hash = createHash("sha256")
  for (const path of [...sources, "package-lock.json"]) {
    hash.update(readFileSync(join(root, path)))
  }
  const key = hash.digest("hex").slice(0, 12)
  const kept = join(root, "dist", "guard", `${tag}-${key}`)
  const programs = { app: join(kept, "postuisql"), bench: join(kept, "bench") }
  if (existsSync(programs.app) && existsSync(programs.bench)) {
    return programs
  }
  console.log(`Building ${tag}.`)
  const directory = mkdtempSync(join(tmpdir(), "postuisql-guard-"))
  try {
    const tree = join(directory, "tree")
    extractTag(tag, tree)
    symlinkSync(join(root, "node_modules"), join(tree, "node_modules"), "dir")
    for (const path of sources) {
      cpSync(join(root, path), join(tree, path))
    }
    spawnSync(process.execPath, ["scripts/generate.ts"], { cwd: tree, stdio: "ignore" })
    const built = buildIn(tree)
    mkdirSync(kept, { recursive: true })
    cpSync(built.app, programs.app)
    cpSync(built.bench, programs.bench)
    return programs
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** Measures v0.1.0 and writes its values. */
async function record(file: string, rounds: number): Promise<number> {
  const results = await measure(buildReference(), guarded, rounds)
  const reference: Reference = {
    tag,
    machine: machineName(),
    date: new Date().toISOString().slice(0, 10),
    values: Object.fromEntries([...results].map(([id, value]) => [id, Number(value.toFixed(3))])),
  }
  const others = readReferences(file).filter(({ machine }) => machine !== reference.machine)
  writeFileSync(file, `${JSON.stringify({ machines: [...others, reference] }, null, 2)}\n`)
  console.log(`Recorded ${tag} on ${reference.machine}.`)
  return 0
}

/**
 * Measures what seems worse again, in turns with v0.1.0: the same machine gives other times when it
 * is busy, and also when it rests. Returns the comparisons that changed.
 */
async function measureInTurns(
  reference: Reference,
  programs: Programs,
  old: Programs,
  doubtful: readonly Measurement[],
  rounds: number,
): Promise<Comparison[]> {
  const comparisons = new Map<string, Comparison>()
  const now: Results = new Map()
  const before: Results = new Map()
  let left = doubtful
  for (let round = 1; round <= rounds * 2 && left.length > 0; round++) {
    await measure(old, left, 1, before)
    await measure(programs, left, 1, now)
    if (round < Math.min(3, rounds)) {
      // One slow moment of v0.1.0 must not excuse the other.
      continue
    }
    left = left.filter((measurement) => {
      const { id } = measurement
      const comparison = compare(measurement, now.get(id) ?? Number.NaN, reference, before.get(id))
      comparisons.set(id, comparison)
      // Noise never doubles a limit that was just measured: such a one is not worth the wait.
      return isWorse(comparison) && comparison.value <= comparison.limit * 2
    })
  }
  return [...comparisons.values()]
}

async function guard(
  reference: Reference,
  programs: Programs,
  old: () => Programs,
  chosen: readonly Measurement[],
  rounds: number,
): Promise<number> {
  const results = await measure(programs, chosen, rounds)
  const first = chosen.map((measurement) =>
    compare(measurement, results.get(measurement.id) ?? Number.NaN, reference),
  )
  const seemWorse = new Set(first.filter(isWorse).map(({ id }) => id))
  const doubtful = chosen.filter(({ id }) => seemWorse.has(id))
  const again =
    doubtful.length === 0 ? [] : await measureInTurns(reference, programs, old(), doubtful, rounds)
  const comparisons = first.map((one) => again.find(({ id }) => id === one.id) ?? one)
  console.log(comparisonTable(comparisons, tag))
  const load = (loadavg()[0] ?? 0).toFixed(0)
  console.log(`\nLoad ${load} on ${availableParallelism()} processors.`)
  if (again.length > 0) {
    const names = again.map(({ name }) => name).join(", ")
    console.log(`Measured again in turns with ${tag}: ${names}.`)
  }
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
      "old-app": { type: "string" },
      "old-bench": { type: "string" },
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
  const chosen = guarded.filter(({ id }) => only === undefined || only.includes(id))
  if (chosen.length === 0) {
    const ids = guarded.map(({ id }) => id).join(", ")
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
  const { "old-app": oldApp, "old-bench": oldBench } = options
  const old = () =>
    oldApp === undefined
      ? buildReference()
      : { app: resolve(oldApp), bench: resolve(oldBench ?? benchBinaryPath) }
  return guard(reference, built, old, chosen, rounds)
}

if (import.meta.main) {
  process.exitCode = await main()
}
