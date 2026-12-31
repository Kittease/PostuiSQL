// Measures the native executable against the budgets of docs/spec.md: npm run bench [-- <option>...]
//
//   --no-build      measure the executables of the last run
//   --step <n>      read one window of rows in n when the large table is scanned: 25 unless given
//
// It needs the development server (npm run db:up) and only reads the `shop` database. A machine
// that is busy gives longer times: the fastest ones are then the closest to the truth. It ends with
// status 1 when a budget is missed.
import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { availableParallelism, loadavg, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import {
  frameBudget,
  isMet,
  type Measure,
  memoryBudget,
  reportOf,
  startBudget,
} from "./bench-report.ts"
import { databaseUrl } from "./database.ts"
import { benchBinaryPath, binaryPath } from "./paths.ts"

const url = databaseUrl("shop", "readonly")

/** How many times the program is started. The first time does not count: it fills the caches. */
const starts = 30

const { values: options } = parseArgs({
  options: { "no-build": { type: "boolean" }, step: { type: "string", default: "25" } },
})
if (!/^[1-9]\d*$/.test(options.step)) {
  throw new Error(`--step is "${options.step}". Give a whole number from 1.`)
}

const directory = mkdtempSync(join(tmpdir(), "postuisql-bench-"))
/** Without the profiles, the settings and the passwords of whoever runs this. */
const env = {
  ...process.env,
  HOME: directory,
  USERPROFILE: directory,
  TERM: "xterm-256color",
  COLORTERM: "truecolor",
}

function build(entry: string, output: string): void {
  const { status } = spawnSync(process.execPath, ["scripts/build.ts", entry, output], {
    stdio: "inherit",
  })
  if (status !== 0) {
    throw new Error(`${entry} does not build. See the errors above.`)
  }
}

/** Resolves once what a program prints has `text`, with all it printed. */
function printed(child: ChildProcess, text: string): Promise<string> {
  return new Promise((done, fail) => {
    let output = ""
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("latin1")
      if (output.includes(text)) {
        done(output)
      }
    })
    child.on("error", fail)
    child.on("close", () => fail(new Error(`The program ended early: ${JSON.stringify(output)}`)))
  })
}

/**
 * Starts the program in a terminal, and returns the milliseconds from just before to the end of its
 * first frame.
 */
async function startOnce(): Promise<number> {
  // The shell becomes the program once it has said that it is there.
  const line = `stty cols 160 rows 50; printf '[start]'; exec '${resolve(binaryPath)}'`
  const script =
    process.platform === "darwin"
      ? ["-q", "/dev/null", "/bin/sh", "-c", line]
      : ["-qc", line, "/dev/null"]
  // `cat` makes a pipe: what Node gives is a socket, which the `script` of macOS refuses to read.
  const child = spawn("/bin/sh", ["-c", 'cat | script "$@"', "sh", ...script], {
    cwd: directory,
    env: { ...env, SHELL: "/bin/sh" },
    detached: true,
  })
  child.stdin.on("error", () => {})
  const ended = new Promise((done) => child.on("close", done))
  try {
    const started = printed(child, "[start]").then(() => performance.now())
    // What ends a frame, for a terminal that shows it at once.
    const drawn = printed(child, "\u001b[?2026l").then(() => performance.now())
    const [start, end] = await Promise.all([started, drawn])
    return end - start
  } finally {
    if (child.pid !== undefined && child.exitCode === null) {
      process.kill(-child.pid, "SIGKILL")
    }
    await ended
  }
}

/** The most memory a process ever used, in megabytes. */
function peakMemory(pid: number): number {
  if (process.platform === "darwin") {
    // Unlike the resident size, it counts the memory that the system has compressed.
    const { stdout } = spawnSync("footprint", ["-f", "bytes", String(pid)], { encoding: "utf8" })
    return Number(/phys_footprint_peak: (\d+)/.exec(stdout)?.[1]) / 1e6
  }
  const status = readFileSync(`/proc/${pid}/status`, "utf8")
  return (Number(/VmHWM:\s+(\d+) kB/.exec(status)?.[1]) * 1024) / 1e6
}

/** Runs a scenario of `test/programs/bench.ts`. */
async function measure(
  scenario: "scroll" | "help" | "typing" | "insert" | "chart" | "scan",
  ...args: readonly string[]
) {
  const child = spawn(resolve(benchBinaryPath), [scenario, url, ...args], {
    cwd: directory,
    env,
    stdio: ["pipe", "pipe", "inherit"],
  })
  const { times }: { times: number[] } = JSON.parse(await printed(child, "\n"))
  const memory = child.pid === undefined ? Number.NaN : peakMemory(child.pid)
  const ended = new Promise((done) => child.on("close", done))
  child.stdin.end()
  await ended
  return { times, memory }
}

if (process.platform === "win32") {
  throw new Error("The benchmark needs a terminal and a tool that Windows does not have.")
}
try {
  if (options["no-build"] !== true) {
    build("src/main.ts", binaryPath)
    build("test/programs/bench.ts", benchBinaryPath)
  }
  // As for a user who has a few profiles.
  mkdirSync(join(directory, ".postuisql"))
  const profiles = Array.from(
    { length: 10 },
    (_, index) => `[profiles.shop-${index}]\nhost = "localhost"\ndatabase = "shop"\nuser = "ada"\n`,
  )
  writeFileSync(join(directory, ".postuisql", "profiles.toml"), profiles.join("\n"))

  const measures: Measure[] = []
  const first: number[] = []
  for (let count = 0; count <= starts; count++) {
    first.push(await startOnce())
  }
  measures.push({ name: "Start to first frame", budget: startBudget, values: first.slice(1) })
  const scroll = await measure("scroll")
  measures.push({
    name: "`Ctrl+d` in 1,000,000 rows",
    budget: frameBudget,
    values: scroll.times,
  })
  const help = await measure("help")
  measures.push({ name: "A key in the help", budget: frameBudget, values: help.times })
  const typing = await measure("typing")
  measures.push({
    name: "A letter in 2,000 lines of SQL",
    budget: frameBudget,
    values: typing.times,
  })
  const insert = await measure("insert")
  measures.push({
    name: "A letter in a statement of 2,000 lines",
    budget: frameBudget,
    values: insert.times,
  })
  const chart = await measure("chart")
  measures.push({
    name: "A block of a report with 10,000 rows, full screen",
    budget: frameBudget,
    values: chart.times,
  })
  const scan = await measure("scan", options.step)
  measures.push({
    name: "Memory after 1,000,000 rows",
    budget: memoryBudget,
    values: [scan.memory],
  })
  console.log(reportOf(measures))
  const [load = 0] = loadavg()
  console.log(`\nLoad ${load.toFixed(0)} on ${availableParallelism()} processors.`)
  process.exitCode = measures.every(isMet) ? 0 : 1
} finally {
  rmSync(directory, { recursive: true, force: true })
}
