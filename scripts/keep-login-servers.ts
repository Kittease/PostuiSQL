// Keeps the test servers of MySQL and MariaDB for a run: node scripts/keep-login-servers.ts
//
// Started by `startKeeper` of `login-servers.ts`, which explains what it is for. It prints the port
// where it gives turns once the servers are ready. It ends, and removes them, when its standard input
// does: that also happens when the process that started it is killed.
import { createServer, type Socket } from "node:net"
import { fileURLToPath } from "node:url"
import { loginServersQueue } from "./limits.ts"
import {
  type LoginServerVersion,
  type RunningServer,
  rootPassword,
  type Turn,
  versions,
} from "./login-servers.ts"
import { type End, run } from "./run.ts"
import { isRunning, takeSlot } from "./slots.ts"

const certificates = fileURLToPath(new URL("../test/fixtures/tls", import.meta.url))

/** The label of our containers. Its value is the number of the process that keeps them. */
const label = "postuisql.login-keeper"

/** How long a server can take to start: it only catches a hang. */
const startMs = 300_000

/** The databases that a server has from the start. */
const ownDatabases = ["information_schema", "mysql", "performance_schema", "sys"]

/** A server with what it had when it started, to find what a test changed. */
interface KeptServer extends RunningServer {
  readonly version: LoginServerVersion
  readonly accounts: ReadonlySet<string>
  readonly settings: ReadonlyMap<string, string>
}

const containers: string[] = []
let isEnding = false

function docker(args: readonly string[]): Promise<End> {
  return run("docker", args, { stdio: "pipe" })
}

async function need(args: readonly string[]): Promise<string> {
  const { status, stdout, stderr } = await docker(args)
  if (status !== 0) {
    throw new Error(`docker ${args[0]} failed: ${`${stdout}${stderr}`.trim()}`)
  }
  return stdout
}

async function remove(names: readonly string[]): Promise<void> {
  if (names.length > 0) {
    await need(["rm", "--force", "--volumes", ...names])
  }
}

/** Removes the containers of keepers that were killed. Those of a keeper that runs stay. */
async function removeAbandoned(): Promise<void> {
  const format = `{{.Names}} {{.Label "${label}"}}`
  const list = await need(["ps", "--all", "--filter", `label=${label}`, "--format", format])
  const abandoned = list.split("\n").flatMap((line) => {
    const [name = "", keeper = ""] = line.split(" ")
    return /^\d+$/.test(keeper) && !isRunning(Number(keeper)) ? [name] : []
  })
  await remove(abandoned)
}

/** Runs SQL as `root` with the client of the container, and gives the columns of each row. */
async function query(name: string, isMariaDb: boolean, sql: string): Promise<string[][]> {
  // A session starts with the modes that a test gave to the server, and some change how a text in
  // quotes is read.
  const safe = `SET sql_mode = '';\n${sql}`
  const output = await need([
    ...["exec", "--env", `MYSQL_PWD=${rootPassword}`, name, isMariaDb ? "mariadb" : "mysql"],
    ...["--user=root", "--batch", "--raw", "--skip-column-names", `--execute=${safe}`],
  ])
  return output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.split("\t"))
}

async function readAccounts(name: string, isMariaDb: boolean): Promise<string[]> {
  const sql = "SELECT CONCAT(QUOTE(user), '@', QUOTE(host)) FROM mysql.user"
  return (await query(name, isMariaDb, sql)).map(([account = ""]) => account)
}

async function readSettings(name: string, isMariaDb: boolean): Promise<Map<string, string>> {
  const rows = await query(name, isMariaDb, "SHOW GLOBAL VARIABLES")
  return new Map(
    rows
      // Not a setting: the server counts its transactions there.
      .filter(([setting]) => setting !== "gtid_executed")
      .map(([setting = "", ...value]) => [setting, value.join("\t")]),
  )
}

/** What happened to a container that should run, for the message of an error. */
async function explain(name: string): Promise<string> {
  const format = "{{.State.Status}}{{if .State.OOMKilled}}, out of memory{{end}}"
  const { stdout } = await docker(["inspect", "--format", format, name])
  const logs = await docker(["logs", "--tail", "20", name])
  return `Its container is ${stdout.trim() || "gone"}.\n${logs.stdout}${logs.stderr}`
}

/**
 * Starts a server on a free port of 127.0.0.1, and waits until it takes connections. Returns null
 * when Docker published no port for it.
 */
async function tryStart(version: LoginServerVersion): Promise<KeptServer | null> {
  const { image, isMariaDb, args, memoryMb } = version
  const name = `postuisql-login-${image.replace(/[^a-z0-9]+/g, "-")}-${process.pid}-${containers.length}`
  containers.push(name)
  await need([
    ...["run", "--detach", "--name", name, "--label", `${label}=${process.pid}`],
    // Without swap. When Docker itself has no memory left, these servers go first.
    ...["--memory", `${memoryMb}m`, "--memory-swap", `${memoryMb}m`, "--oom-score-adj", "1000"],
    ...["--publish", "127.0.0.1:0:3306", "--tmpfs", "/var/lib/mysql"],
    ...["--volume", `${certificates}:/certificates:ro`],
    ...["--env", `MYSQL_ROOT_PASSWORD=${rootPassword}`, image],
    ...["--ssl-ca=/certificates/ca.crt", "--ssl-cert=/certificates/server.crt"],
    ...["--ssl-key=/certificates/server.key", ...args],
  ])
  // Over TCP: while the image prepares its files, the server listens on its socket only.
  const pinger = isMariaDb ? "mariadb-admin" : "mysqladmin"
  const ping = ["exec", name, pinger, "ping", "--host=127.0.0.1", "--silent"]
  const limit = Date.now() + startMs
  while ((await docker(ping)).status !== 0) {
    if (isEnding) {
      throw new Error("The run was stopped.")
    }
    const { stdout } = await docker(["inspect", "--format", "{{.State.Running}}", name])
    if (stdout.trim() !== "true" || Date.now() > limit) {
      throw new Error(`${image} did not start. ${await explain(name)}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  const published = await docker(["port", name, "3306/tcp"])
  const port = Number(/:(\d+)$/m.exec(published.stdout)?.[1] ?? 0)
  if (published.status !== 0 || port === 0) {
    await remove([name])
    return null
  }
  return {
    image,
    name,
    port,
    version,
    accounts: new Set(await readAccounts(name, isMariaDb)),
    settings: await readSettings(name, isMariaDb),
  }
}

async function start(version: LoginServerVersion): Promise<KeptServer> {
  // When many containers start at once, Docker can run one without publishing its port.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const server = await tryStart(version)
    if (server !== null) {
      return server
    }
  }
  throw new Error(`Docker published no port for ${version.image}, three times in a row.`)
}

/** Writes the value of a setting as SQL. The server refuses a number that is given as a text. */
function literal(value: string): string {
  return /^-?\d+(\.\d+)?$/.test(value)
    ? value
    : `'${value.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`
}

/** Puts a server back to what it was when it started. */
async function reset(server: KeptServer): Promise<void> {
  const { name, accounts, settings } = server
  const { isMariaDb } = server.version
  const ask = (sql: string) => query(name, isMariaDb, sql)
  // First, because a session that is left could keep a table locked.
  const sessions = await ask(`SELECT id FROM information_schema.processlist
    WHERE id <> CONNECTION_ID() AND command NOT IN ('Daemon', 'Binlog Dump')
      AND user NOT IN ('event_scheduler', 'system user')`)
  for (const [id = ""] of sessions) {
    // It can end by itself before.
    await ask(`KILL ${id}`).catch(() => {})
  }
  const databases = (await ask("SHOW DATABASES"))
    .map(([database = ""]) => database)
    .filter((database) => !ownDatabases.includes(database))
  const added = (await readAccounts(name, isMariaDb)).filter((account) => !accounts.has(account))
  const now = await readSettings(name, isMariaDb)
  const changed = [...settings].filter(([setting, before]) => now.get(setting) !== before)
  await ask(
    [
      ...databases.map((database) => `DROP DATABASE \`${database.replaceAll("`", "``")}\``),
      ...added.map((account) => `DROP USER ${account}`),
      ...changed.map(([setting, before]) => `SET GLOBAL ${setting} = ${literal(before)}`),
      ...(isMariaDb ? [] : ["RESET PERSIST"]),
      // MySQL then forgets the passwords that it has seen.
      "FLUSH PRIVILEGES",
    ].join(";\n"),
  )
  // What `INTO OUTFILE` wrote: a file that is there cannot be written again.
  await need(["exec", "--user", "root", name, "sh", "-c", "rm -rf /tmp/* /var/lib/mysql-files/*"])
}

/** Gives the servers to one program after the other, in the order they came. */
class Turns {
  readonly #servers: readonly KeptServer[]
  readonly #waiting: Socket[] = []
  #isTaken = false
  #isClean = true

  constructor(servers: readonly KeptServer[]) {
    this.#servers = servers
  }

  /** Adds a program to those that wait. Its turn ends when it closes the connection. */
  add(socket: Socket): void {
    this.#waiting.push(socket)
    // A program that is killed can end the connection with an error.
    socket.on("error", () => {})
    socket.resume()
    socket.on("close", () => {
      const place = this.#waiting.indexOf(socket)
      if (place !== -1) {
        this.#waiting.splice(place, 1)
        return
      }
      this.#isTaken = false
      void this.#giveNext()
    })
    void this.#giveNext()
  }

  async #giveNext(): Promise<void> {
    if (this.#isTaken || this.#waiting.length === 0) {
      return
    }
    this.#isTaken = true
    const error = this.#isClean ? "" : await this.#clean()
    // Those who waited may have left in the meantime.
    const socket = this.#waiting.shift()
    if (socket === undefined) {
      this.#isTaken = false
      return
    }
    this.#isClean = false
    const servers = this.#servers.map(({ image, name, port }) => ({ image, name, port }))
    const turn: Turn = { servers: error === "" ? servers : [], error }
    socket.write(`${JSON.stringify(turn)}\n`)
  }

  /** Resets every server, and returns why one could not be, or an empty text. */
  async #clean(): Promise<string> {
    const errors = await Promise.all(
      this.#servers.map(async (server) => {
        try {
          await reset(server)
          return ""
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          return `${server.image} is not as it was before the last test file. ${reason}\n${await explain(server.name)}`
        }
      }),
    )
    const error = errors.filter((text) => text !== "").join("\n")
    this.#isClean = error === ""
    return error
  }
}

/** Starts a server of each version. Waits for all of them, also when one fails. */
async function startAll(): Promise<KeptServer[]> {
  const results = await Promise.allSettled(versions.map(start))
  const failed = results.flatMap((result) =>
    result.status === "rejected" ? [(result.reason as Error).message] : [],
  )
  if (failed.length > 0) {
    throw new Error(failed.join("\n"))
  }
  return results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []))
}

const ended = new Promise<void>((resolve) => {
  const end = () => {
    isEnding = true
    resolve()
  }
  process.stdin.on("end", end).on("error", end).resume()
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, end)
  }
})
// Nobody may read what we say any more.
process.stderr.on("error", () => {})

const waiting = takeSlot(loginServersQueue(), {
  noticeMs: 1000,
  describe: (ahead) =>
    `Waiting for the test servers of MySQL and MariaDB: ${ahead} ${ahead === 1 ? "run" : "runs"} ahead.`,
})
// The end of the process gives back a place in the queue.
if ((await Promise.race([waiting, ended])) === undefined) {
  process.exit()
}
try {
  await removeAbandoned()
  const turns = new Turns(await startAll())
  const listener = createServer((socket) => turns.add(socket))
  listener.listen(0, "127.0.0.1", () => {
    const address = listener.address()
    process.stdout.write(`${typeof address === "object" ? address?.port : 0}\n`)
  })
  await ended
} catch (error) {
  if (!isEnding) {
    console.error(error instanceof Error ? error.message : error)
  }
  process.exitCode = 1
} finally {
  await remove(containers)
}
process.exit()
