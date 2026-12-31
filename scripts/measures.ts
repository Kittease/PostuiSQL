// What `npm run bench` and `npm run guard` measure on the native executable, and how. It needs the
// development server (npm run db:up), and only reads its `shop` database.
import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  type Budget,
  connectBudget,
  filterBudget,
  frameBudget,
  lastRowBudget,
  memoryBudget,
  queryBudget,
  restBudget,
  sizeBudget,
  startBudget,
} from "./bench-report.ts"
import { databaseUrl } from "./database.ts"

/** The executables to measure. */
export interface Programs {
  /** PostuiSQL. */
  readonly app: string
  /** `test/programs/bench.ts`, for what happens between two keys. */
  readonly bench: string
  /** `test/programs/bench-added.ts`, only needed for the measures that are `added`. */
  readonly added?: string
}

/** Where the programs run: a home directory with a few profiles, and nothing of whoever runs this. */
export interface Stage extends Programs {
  readonly directory: string
  readonly env: NodeJS.ProcessEnv
  /** The windows of rows that `memory` moves by, to read only a part of the table. */
  readonly step: number
}

/** Something to measure. */
export interface Measurement {
  /** Its name in files, which never changes. */
  readonly id: string
  readonly name: string
  readonly budget: Budget
  /** Whether v0.1.0 did not have it, so that there is nothing to compare it with. */
  readonly added?: true
  /**
   * Whether `npm run guard` always takes it in turns with v0.1.0, and compares it with that alone: its
   * scenario takes less time than when v0.1.0 was recorded, so the record would let a rise pass.
   */
  readonly beside?: true
  /** One round: values that are close to each other, unless the machine was busy. */
  readonly run: (stage: Stage) => Promise<readonly number[]>
  /**
   * One value of the round, for what starts a program each time. `npm run guard` takes turns with
   * v0.1.0 at each value then, so that both meet the same moments of the machine.
   */
  readonly once?: (stage: Stage) => Promise<number>
}

/** Why this system cannot run the measures, or null. */
export function cannotMeasure(system: NodeJS.Platform = process.platform): string | null {
  return system === "win32"
    ? "The measures need a terminal and a tool that Windows does not have."
    : null
}

/** Prepares the directory of the programs, and removes it once `work` is over. */
export async function withStage<T>(
  programs: Programs,
  work: (stage: Stage) => Promise<T>,
  step = 25,
): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-bench-"))
  try {
    // As for a user who has a few profiles.
    mkdirSync(join(directory, ".postuisql"))
    const { hostname, port, username, pathname } = new URL(databaseUrl("shop", "readonly"))
    const profiles = Array.from(
      { length: 10 },
      (_, index) =>
        `[profiles.shop-${index}]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${pathname.slice(1)}"\nuser = "${username}"\n`,
    )
    writeFileSync(join(directory, ".postuisql", "profiles.toml"), profiles.join("\n"))
    const env: NodeJS.ProcessEnv = {}
    for (const [name, value] of Object.entries(process.env)) {
      // They would change where the programs connect.
      if (!name.startsWith("PG") && name !== "DATABASE_URL") {
        env[name] = value
      }
    }
    Object.assign(env, {
      HOME: directory,
      USERPROFILE: directory,
      SHELL: "/bin/sh",
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
    })
    const app = resolve(programs.app)
    const bench = resolve(programs.bench)
    const added = programs.added === undefined ? undefined : resolve(programs.added)
    return await work({ app, bench, added, directory, env, step })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** Resolves once what a program prints matches, with the match and the time. */
function printed(
  child: ChildProcess,
  pattern: RegExp,
): Promise<{ match: RegExpExecArray; at: number }> {
  return new Promise((done, fail) => {
    let output = ""
    child.stdout?.on("data", (chunk: Buffer) => {
      const at = performance.now()
      output += chunk.toString("latin1")
      const match = pattern.exec(output)
      if (match !== null) {
        done({ match, at })
      }
    })
    child.on("error", fail)
    child.on("close", () => fail(new Error(`The program ended early: ${JSON.stringify(output)}`)))
  })
}

/** A program that was started in a terminal, and what it has shown. */
interface Shown {
  /** From just before the start to the text that was waited for. */
  readonly ms: number
  readonly pid: number
}

/**
 * Starts the interface in a terminal of 160x50, waits until it writes what matches, then stops it.
 *
 * @param inspect what to do with the program before it is stopped.
 */
async function show<T>(
  stage: Stage,
  args: readonly string[],
  pattern: RegExp,
  inspect: (shown: Shown) => T | Promise<T>,
): Promise<T> {
  const command = [stage.app, ...args].map((word) => `'${word}'`).join(" ")
  // The shell becomes the program once it has said that it is there, so they have the same pid.
  const line = `stty cols 160 rows 50; printf '[start %s]' $$; exec ${command}`
  const script =
    process.platform === "darwin"
      ? ["-q", "/dev/null", "/bin/sh", "-c", line]
      : ["-qc", line, "/dev/null"]
  // `cat` makes a pipe: what Node gives is a socket, which the `script` of macOS refuses to read.
  const child = spawn("/bin/sh", ["-c", 'cat | script "$@"', "sh", ...script], {
    cwd: stage.directory,
    env: stage.env,
    detached: true,
  })
  child.stdin.on("error", () => {})
  const ended = new Promise((done) => child.on("close", done))
  try {
    const [start, end] = await Promise.all([
      printed(child, /\[start (\d+)\]/),
      printed(child, pattern),
    ])
    return await inspect({ ms: end.at - start.at, pid: Number(start.match[1]) })
  } finally {
    if (child.pid !== undefined && child.exitCode === null) {
      process.kill(-child.pid, "SIGKILL")
    }
    await ended
  }
}

/** The end of a frame, for a terminal that shows it at once. */
const frame = /\[\?2026l/

/** The name of a table that comes last, once the catalog is there. */
const catalog = /type_samples/

/** The memory of a process in megabytes: now, and the most it ever used. */
function memoryOf(pid: number): { now: number; peak: number } {
  if (process.platform === "darwin") {
    // Unlike the resident size, it counts the memory that the system has compressed.
    const { stdout } = spawnSync("footprint", ["-f", "bytes", String(pid)], { encoding: "utf8" })
    const read = (name: string) => Number(new RegExp(`${name}: (\\d+)`).exec(stdout)?.[1]) / 1e6
    return { now: read("phys_footprint"), peak: read("phys_footprint_peak") }
  }
  const status = readFileSync(`/proc/${pid}/status`, "utf8")
  const read = (name: string) =>
    (Number(new RegExp(`${name}:\\s+(\\d+) kB`).exec(status)?.[1]) * 1024) / 1e6
  return { now: read("VmRSS"), peak: read("VmHWM") }
}

/** Runs a scenario of `test/programs/bench.ts`, or of another program that works the same way. */
async function scenario(stage: Stage, name: string, size?: number, program = stage.bench) {
  const args = [name, databaseUrl("shop", "readonly"), ...(size === undefined ? [] : [`${size}`])]
  const child = spawn(program, args, {
    cwd: stage.directory,
    env: stage.env,
    stdio: ["pipe", "pipe", "inherit"],
  })
  const ended = new Promise((done) => child.on("close", done))
  const { match } = await printed(child, /^.*\n/)
  const { times }: { times: number[] } = JSON.parse(match[0])
  const memory = child.pid === undefined ? Number.NaN : memoryOf(child.pid).peak
  child.stdin.end()
  await ended
  return { times, memory }
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** Runs something several times, one after the other. */
async function repeat(count: number, once: () => Promise<number>): Promise<number[]> {
  const values: number[] = []
  while (values.length < count) {
    values.push(await once())
  }
  return values
}

/** A round of ten values, each of which starts the program. */
function tenTimes(once: (stage: Stage) => Promise<number>): Pick<Measurement, "run" | "once"> {
  return { run: (stage) => repeat(10, () => once(stage)), once }
}

/**
 * Runs a query as a script does, and returns the milliseconds from its start to its end. More than a
 * third of them are the keychain, which is asked first through a program of the system: no other
 * measure waits for a second program to start, so none changes as much with what the machine does.
 */
function runQuery(stage: Stage): Promise<number> {
  const sql = "SELECT * FROM orders ORDER BY id LIMIT 1000"
  return new Promise((done, fail) => {
    const start = performance.now()
    const child = spawn(stage.app, ["query", "shop-0", sql, "--format", "json"], {
      cwd: stage.directory,
      env: { ...stage.env, PGPASSWORD: "readonly" },
      stdio: ["ignore", "pipe", "pipe"],
    })
    child.stdout.resume()
    let messages = ""
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      messages += text
    })
    child.on("error", fail)
    child.on("close", (status) => {
      const end = performance.now()
      if (status === 0) {
        done(end - start)
      } else {
        fail(new Error(`postuisql query ended with ${status}: ${messages.trim()}`))
      }
    })
  })
}

/** Everything that is measured, in the order of the reports. */
export const measurements: readonly Measurement[] = [
  {
    id: "size",
    name: "Size of the executable",
    budget: sizeBudget,
    run: async ({ app }) => [statSync(app).size / 1e6],
  },
  {
    id: "start",
    name: "Start to first frame",
    budget: startBudget,
    ...tenTimes((stage) => show(stage, [], frame, ({ ms }) => ms)),
  },
  {
    id: "connect",
    name: "Start to the tables of the server",
    budget: connectBudget,
    ...tenTimes((stage) => show(stage, [databaseUrl("shop", "readonly")], catalog, ({ ms }) => ms)),
  },
  {
    id: "query",
    name: "`postuisql query`, from start to end",
    budget: queryBudget,
    ...tenTimes(runQuery),
  },
  {
    id: "last-row",
    name: "Open 1,000,000 rows and reach the last one",
    budget: lastRowBudget,
    run: async (stage) => (await scenario(stage, "last-row")).times,
  },
  {
    id: "filter",
    name: "Change a filter, to the rows",
    budget: filterBudget,
    run: async (stage) => (await scenario(stage, "filter")).times,
  },
  {
    id: "scroll",
    name: "`Ctrl+d` in 1,000,000 rows",
    budget: frameBudget,
    run: async (stage) => (await scenario(stage, "scroll")).times,
  },
  {
    id: "help",
    name: "A key in the help",
    budget: frameBudget,
    run: async (stage) => (await scenario(stage, "help")).times,
  },
  {
    id: "typing",
    name: "A letter in 5,000 lines of SQL",
    budget: frameBudget,
    beside: true,
    run: async (stage) => (await scenario(stage, "typing", 5000)).times,
  },
  {
    id: "insert",
    name: "A letter in a statement of 2,000 lines",
    budget: frameBudget,
    beside: true,
    run: async (stage) => (await scenario(stage, "insert")).times,
  },
  {
    id: "chart",
    name: "A block of a report with 10,000 rows, full screen",
    budget: frameBudget,
    added: true,
    run: async (stage) => (await scenario(stage, "chart", undefined, stage.added)).times,
  },
  {
    id: "rest",
    name: "Memory at rest, connected",
    budget: restBudget,
    run: (stage) =>
      repeat(3, () =>
        show(stage, [databaseUrl("shop", "readonly")], catalog, async ({ pid }) => {
          // What it needed to connect is freed soon after.
          await pause(1000)
          return memoryOf(pid).now
        }),
      ),
  },
  {
    id: "memory",
    name: "Memory after 1,000,000 rows",
    budget: memoryBudget,
    run: async (stage) => [(await scenario(stage, "scan", stage.step)).memory],
  },
]
