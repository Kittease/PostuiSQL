// Servers of MySQL and MariaDB for what a shared one cannot do: several versions, the certificates of
// `test/fixtures/tls/`, and accounts for each way to log in. A file has them for itself while it
// runs, and may change anything. `scripts/login-servers.ts` says how a run starts them once.
import { spawnSync } from "node:child_process"
import { connect } from "node:net"
import { after, before } from "node:test"
import {
  keeperVariable,
  type LoginServerVersion,
  type RunningServer,
  rootPassword,
  startKeeper,
  type Turn,
  versions,
} from "../../scripts/login-servers.ts"

export { rootPassword }

/** The password of the accounts, longer than a nonce and not only ASCII. */
export const accountPassword = "pässword of the tests, 日本 🐬"

/** A server that runs. */
export interface LoginServer {
  readonly version: LoginServerVersion
  readonly port: number
  /** Runs SQL as `root` with the client of the container. Throws on the first error. */
  readonly run: (sql: string) => string
  /** Runs a command in the container, as its `root`. */
  readonly shell: (command: string) => string
}

/** Makes sure that the tests of this process, and the programs that they run, have a keeper. */
async function provideKeeper(): Promise<() => Promise<void>> {
  if ((process.env[keeperVariable] ?? "") !== "") {
    return async () => {}
  }
  const keeper = await startKeeper()
  process.env[keeperVariable] = String(keeper.port)
  return async () => {
    process.env[keeperVariable] = ""
    await keeper.stop()
  }
}

/**
 * Starts the servers once for the programs that the tests of this file run, when they were not
 * started for the whole run. Call it once, at the top of a file that runs others natively.
 */
export function shareLoginServers(): void {
  let stop = async () => {}
  before(async () => {
    stop = await provideKeeper()
  })
  after(() => stop())
}

/**
 * Gives a file a server of each version, as new: without a database, an account or a setting of
 * another file. Call it once, at the top of a file or of its `describe`. The list is empty until the
 * tests start. The file waits for its turn, and the next one has the servers after its last test.
 *
 * ```ts
 * const servers = useLoginServers((server) => {
 *   server.run("CREATE DATABASE shop")
 * })
 *
 * test("answers", () => onEach(servers, async (server) => { ... }))
 * ```
 *
 * @param prepare what to do on each server before the tests.
 */
export function useLoginServers(
  prepare: (server: LoginServer) => void | Promise<void> = () => {},
): readonly LoginServer[] {
  const servers: LoginServer[] = []
  let stop = async () => {}
  let giveBack = () => {}
  const end = async () => {
    giveBack()
    await stop()
  }
  before(async () => {
    try {
      stop = await provideKeeper()
      const turn = await takeTurn(Number(process.env[keeperVariable]), (leave) => {
        giveBack = leave
      })
      for (const running of turn.servers) {
        servers.push(serverOf(running))
      }
      await onEach(servers, async (server) => {
        await prepare(server)
      })
    } catch (error) {
      // A native executable then skips `after`, and would wait forever with its connection open.
      await end()
      throw error
    }
  })
  after(end)
  return servers
}

/** Waits for the servers, without a limit: other files have them first. */
function takeTurn(port: number, onConnect: (giveBack: () => void) => void): Promise<Turn> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1")
    onConnect(() => socket.destroy())
    let text = ""
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8")
      if (text.endsWith("\n")) {
        const turn: Turn = JSON.parse(text)
        if (turn.error === "") {
          resolve(turn)
        } else {
          reject(new Error(turn.error))
        }
      }
    })
    socket.on("error", (error) => reject(error))
    socket.on("close", () => reject(new Error("The keeper of the test servers is gone.")))
  })
}

function need(args: readonly string[], input = ""): string {
  // Not destructured: scriptc cannot, and this also runs as a native executable.
  const result = spawnSync("docker", [...args], { encoding: "utf8", input })
  const output = `${result.stdout}${result.stderr}`.trim()
  if (result.status !== 0) {
    throw new Error(`docker ${args[0]} failed: ${output}`)
  }
  return output
}

function serverOf({ image, name, port }: RunningServer): LoginServer {
  const version = versions.find((one) => one.image === image)
  if (version === undefined) {
    throw new Error(`The keeper of the test servers has ${image}, which is not in the list.`)
  }
  const client = version.isMariaDb ? "mariadb" : "mysql"
  const env = ["--env", `MYSQL_PWD=${rootPassword}`]
  return {
    version,
    port,
    run: (sql) =>
      need(["exec", "--interactive", ...env, name, client, "--user=root", "--batch"], sql),
    shell: (command) => need(["exec", "--user", "root", name, "sh", "-c", command]),
  }
}

/** Runs the same checks on every server at the same time, and says which one fails. */
export async function onEach(
  servers: readonly LoginServer[],
  check: (server: LoginServer) => Promise<void>,
): Promise<void> {
  if (servers.length !== versions.length) {
    throw new Error(`${servers.length} servers run, not ${versions.length}.`)
  }
  await Promise.all(
    servers.map(async (server) => {
      try {
        await check(server)
      } catch (error) {
        const { image } = server.version
        throw new Error(`${image}: ${error instanceof Error ? error.stack : String(error)}`)
      }
    }),
  )
}
