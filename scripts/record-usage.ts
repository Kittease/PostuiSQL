// Records the usage profile that every build of PostuiSQL reads: npm run record:usage [-- --try]
//
//   --try   only work with the instrumented executable of the last run, and write each screen in
//           dist/usage/<name>.txt, to change the scenarios
//
// It builds an instrumented PostuiSQL, works with it on the four engines (usage-scenarios.ts), and
// writes what ran most in usage/, which is committed: see usage.ts. It needs the development servers
// (npm run db:up, also with -- mysql and -- mariadb), and macOS or Linux, as scriptc does.
//
// Nothing of whoever runs it is read or changed: the programs have a home directory and databases of
// their own, and copy to their own terminal.
import { execFile } from "node:child_process"
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { parseArgs, promisify } from "node:util"
import { databaseUrl, temporaryName } from "./database.ts"
import { runScriptc } from "./scriptc.ts"
import { developmentServers } from "./servers.ts"
import { usageBlocksPath, usagePath } from "./usage.ts"
import {
  largeFiles,
  usageCommands,
  usageFiles,
  workInShop,
  workWithMuch,
} from "./usage-scenarios.ts"
import { openTerminal, type Terminal } from "./usage-terminal.ts"

const { values: options } = parseArgs({ options: { try: { type: "boolean" } } })

const directory = resolve("dist", "usage")
const instrumented = join(directory, "postuisql")
const records = join(directory, "records")

async function scriptc(...args: string[]): Promise<void> {
  const { status } = await runScriptc(args, "inherit")
  if (status !== 0) {
    throw new Error("scriptc failed. See the errors above.")
  }
}

/** The name of the session with the large table. */
const large = "large"

/**
 * Merges the records. That of the large table counts a thousand times.
 *
 * LLVM compiles for speed the blocks that make 99.9999 % of all the runs, and the rest to be small.
 * With the weight, a block that ran a few times is small, and what goes over each row or each letter
 * is not. It saves 0.8 MB more, and no measure of `npm run bench` is slower.
 */
async function mergeRecords(): Promise<void> {
  const files = readdirSync(records).map((name) => join(records, name))
  let heavy = files.filter((file) => basename(file).startsWith(`${large}-`))
  for (const weight of [10, 100, 1000]) {
    const merged = join(directory, `${large}-${weight}.profdata`)
    const tenTimes = Array.from({ length: 10 }, () => heavy).flat()
    await scriptc("merge-profiles", "-o", merged, ...tenTimes)
    heavy = [merged]
  }
  const others = files.filter((file) => !basename(file).startsWith(`${large}-`))
  await scriptc("merge-profiles", "-o", usagePath, "--sparse", ...heavy, ...others)
}

const common = ["build", "src/main.ts", "--node-islands=off", "--strip", "--no-keep-llvm"]

/** The environment of the programs of a session, whose home directory is `home`. */
function environment(session: string, home: string): NodeJS.ProcessEnv {
  const { PATH, LANG } = process.env
  return {
    PATH,
    LANG,
    HOME: home,
    SHELL: "/bin/sh",
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    PGPASSWORD: "postuisql",
    MYSQL_PWD: "postuisql",
    // What is copied goes to the terminal then, not to the clipboard of this computer.
    SSH_TTY: "/dev/tty",
    LLVM_PROFILE_FILE: join(records, `${session}-%p.profraw`),
  }
}

/** Works in a terminal, and stops the program when something is not as expected. */
async function inTerminal(
  name: string,
  args: readonly string[],
  home: string,
  size: { columns: number; rows: number },
  work: (ui: Terminal) => Promise<void>,
): Promise<void> {
  const log = (text: string) => appendFileSync(join(directory, `${name}.txt`), text)
  const ui = openTerminal([instrumented, ...args], {
    cwd: home,
    env: environment(name, home),
    ...size,
    ...(options.try === true ? { log } : {}),
  })
  try {
    await work(ui)
  } finally {
    ui.stop()
  }
}

/** Writes files in the `.postuisql/` directory of a home. */
function writeFiles(home: string, files: Readonly<Record<string, string>>): void {
  for (const [name, text] of Object.entries(files)) {
    const file = join(home, ".postuisql", name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
}

/** The `.postuisql/` directory of a home, with two profiles of the same database. */
function writeHome(home: string, engine: string, url: string): void {
  const { hostname, port, pathname, searchParams } = new URL(url)
  const lines =
    engine === "sqlite"
      ? [`path = ${JSON.stringify(pathname)}`]
      : [
          `host = "${hostname}"`,
          `port = ${port}`,
          `database = "${pathname.slice(1)}"`,
          'user = "postuisql"',
          ...[...searchParams].map(([name, value]) => `${name} = ${value}`),
        ]
  const profiles = ["shop", "spare"].flatMap((name) => [
    `[profiles.${name}]`,
    `engine = "${engine}"`,
    ...lines,
    "",
  ])
  writeFiles(home, { ...usageFiles, "profiles.toml": profiles.join("\n") })
}

/** Works with one engine on a copy of its seed: in the interface, then with the commands. */
async function workWith(
  engine: string,
  /** Where the tables of a copy are, which has the name of its database in MySQL and MariaDB. */
  schemaOf: (database: string) => string,
  columns: number,
  rows: number,
): Promise<void> {
  const server = developmentServers.find((one) => one.engine === engine)
  if (server === undefined) {
    throw new Error(`There is no development server for ${engine}.`)
  }
  const database = temporaryName()
  const home = mkdtempSync(join(tmpdir(), "postuisql-usage-"))
  try {
    server.load()
    server.clone(database)
    const url = server.url(database)
    writeHome(home, engine, url)
    await inTerminal(engine, [], home, { columns, rows }, (ui) =>
      workInShop(ui, schemaOf(database), home),
    )
    for (const args of usageCommands) {
      const limits = { maxBuffer: 64 * 1024 * 1024, timeout: 60_000 }
      // It rejects with what the program printed when that is not a success.
      await promisify(execFile)(instrumented, args, {
        cwd: home,
        env: environment(engine, home),
        ...limits,
      })
    }
  } finally {
    server.drop(database)
    rmSync(home, { recursive: true, force: true })
  }
}

/** The scenarios of the benchmark only read, so they use the database that it uses. */
async function workWithLargeTable(): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "postuisql-usage-"))
  try {
    const url = databaseUrl("shop", "readonly")
    writeFiles(home, largeFiles)
    await inTerminal(large, [url], home, { columns: 160, rows: 50 }, workWithMuch)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

if (process.platform === "win32") {
  throw new Error(
    "scriptc cannot record on Windows. Use macOS or Linux: the profile serves every system.",
  )
}
mkdirSync(directory, { recursive: true })
if (options.try !== true) {
  const pattern = join(records, "%p.profraw")
  await scriptc(...common, "-o", instrumented, "--profile-generate", pattern)
}
rmSync(records, { recursive: true, force: true })
mkdirSync(records)

const started = performance.now()
const works = await Promise.allSettled([
  workWithLargeTable(),
  workWith("postgresql", () => "public", 160, 50),
  workWith("mysql", (database) => database, 160, 50),
  workWith("mariadb", (database) => database, 120, 40),
  workWith("sqlite", () => "main", 200, 60),
])
const failures = works.flatMap((work) => (work.status === "rejected" ? [work.reason] : []))
if (failures.length > 0) {
  throw new AggregateError(failures, failures.map(({ message }) => message).join("\n\n"))
}
console.log(`Worked with PostuiSQL for ${((performance.now() - started) / 1000).toFixed(0)} s.`)

if (options.try !== true) {
  mkdirSync(dirname(usagePath), { recursive: true })
  await mergeRecords()
  rmSync(usageBlocksPath, { force: true })
  process.env.SCRIPTC_RECORD_PROFILE_BLOCKS = resolve(usageBlocksPath)
  await scriptc(...common, "-o", join(directory, "recorded"), "--profile-use", usagePath)
  for (const path of [usagePath, usageBlocksPath]) {
    console.log(`${path}: ${statSync(path).size} bytes`)
  }
}
