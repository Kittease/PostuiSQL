// Backs up a database of PostgreSQL with programs of ours in the place of `pg_dump` and `pg_restore`, to
// show everything that they receive, on every system. `test/config-native.test.ts` copies the executable
// of this suite under their names: the first lines below are what it then does.
import { appendFileSync, readdirSync, readFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { writeNewFile } from "../../../src/config/disk.ts"
import type { Connection, ConnectionTarget } from "../../../src/core/index.ts"
import { createBackupService } from "../../../src/engines/postgresql/backup.ts"
import { isOfSystem } from "./backups.ts"

const program = basename(process.execPath, ".exe")
if (program === "pg_dump" || program === "pg_restore") {
  actAsTool(process.argv.slice(2))
}

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "plan: pg_dump 18.6, .dump",
  'pg_dump: --format=custom --file=backup --no-password --lock-wait-timeout=60000 --strict-names --schema="a""b é"',
  "pg_dump has the password: true",
  "pg_dump has: PATH PGCHANNELBINDING=require PGCONNECT_TIMEOUT=60 PGDATABASE=shop PGGSSENCMODE=disable PGHOST=hôte PGPASSFILE=none PGPASSWORD=*** PGPORT=5433 PGSSLCERT=none PGSSLMODE=verify-full PGSSLROOTCERT=system PGUSER=ada é",
  "pg_restore: --file=<nowhere> backup",
  "pg_restore has the password: false",
  "pg_restore has: PATH PGHOST=hôte",
  "warned: a word about ***",
  "left: shop é.dump",
  "refused: the backup is damaged\\npg_restore failed with the code 1.",
  "left: shop é.dump",
]

const password = "hunter2 é"
const target: ConnectionTarget = {
  host: "hôte",
  port: 5433,
  database: "shop",
  user: "ada é",
  sslMode: "verify-full",
  sslRootCert: null,
  readOnly: true,
  channelBinding: "require",
}

/**
 * A connection that runs nothing: what makes a backup only reads where it goes, and the version of the
 * server. That of the fakes brings so much code that scriptc then warns about other programs.
 */
class UnusedConnection implements Connection {
  readonly target = target
  readonly server = { version: "18.1", versionNumber: 180001, encrypted: true }
  readonly sessionId = null
  readonly warnings = []
  readonly types = []
  readonly transactionState = "idle"
  readonly closed = false
  query(): Promise<never> {
    return this.#refuse()
  }
  execute(): Promise<never> {
    return this.#refuse()
  }
  openPortal(): Promise<never> {
    return this.#refuse()
  }
  transaction(): Promise<never> {
    return this.#refuse()
  }
  cancel(): Promise<never> {
    return this.#refuse()
  }
  close(): Promise<never> {
    return this.#refuse()
  }
  async #refuse(): Promise<never> {
    throw new Error("A backup sends nothing through the connection.")
  }
}

/** What a program received, on one line of JSON. */
interface Received {
  readonly program: string
  readonly args: readonly string[]
  readonly variables: readonly string[]
}

/** Another program, which writes what it received in the backup. */
function actAsTool(args: readonly string[]): void {
  const received: Received = {
    program,
    args,
    variables: Object.keys(process.env).map((name) => `${name}=${process.env[name] ?? ""}`),
  }
  const line = `${JSON.stringify(received)}\n`
  let status = 0
  if (args[0] === "--version") {
    // As on Debian, where the version depends on the host.
    console.log(`${program} (PostgreSQL) ${process.env.PGHOST === "hôte" ? "18.6" : "9.6"} (Shop)`)
  } else if (program === "pg_dump") {
    writeNewFile("backup", line, 0o644)
    console.error(`a word about ${process.env.PGPASSWORD}`)
  } else if (readFileSync("backup", "utf8").includes("damaged")) {
    console.error("the backup is damaged")
    status = 1
  } else {
    appendFileSync("backup", line)
  }
  process.exit(status)
}

export async function run(): Promise<void> {
  const folder = join(dirname(process.cwd()), "sauvegardes é")
  const connection = new UnusedConnection()
  const backups = createBackupService()
  const prepare = (schema: string) =>
    backups.prepare(connection, { kind: "complete", schemas: [schema], tool: null })
  const plan = await prepare('a"b é')
  console.log(`plan: ${plan.madeBy}, ${plan.extension}`)

  const path = join(folder, "shop é.dump")
  const warned: string[] = []
  await backups.write(plan, password, path, {
    onWarning: (message) => {
      warned.push(message)
    },
  })
  for (const line of readFileSync(path, "utf8").trim().split("\n")) {
    const received = JSON.parse(line) as Received
    const args = received.args.join(" ").replace(/--file=(?:NUL|\/dev\/null)/, "--file=<nowhere>")
    console.log(`${received.program}: ${args}`)
    const has = received.variables.some((variable) => variable === `PGPASSWORD=${password}`)
    console.log(`${received.program} has the password: ${has}`)
    const ours: string[] = []
    for (const variable of received.variables) {
      const end = variable.indexOf("=")
      const name = variable.slice(0, end)
      const value = variable.slice(end + 1)
      if (!isOfSystem(name, value)) {
        ours.push(name === "PATH" ? name : variable.replace(password, "***"))
      }
    }
    console.log(`${received.program} has: ${ours.sort().join(" ")}`)
  }
  console.log(`warned: ${warned.join()}`)
  console.log(`left: ${readdirSync(folder).join()}`)

  // Its name is in the arguments that the program writes, and then finds in the file.
  try {
    await backups.write(await prepare("damaged"), password, join(folder, "other.dump"))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.log(
      `refused: ${message.replaceAll("\r", "").replaceAll("\n", "\\n").replaceAll(".exe", "")}`,
    )
  }
  console.log(`left: ${readdirSync(folder).join()}`)
}
