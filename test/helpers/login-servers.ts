// Servers of MySQL and MariaDB that live as long as a test, for what a shared one cannot do: several
// versions, the certificates of `test/fixtures/tls/`, and accounts for each way to log in.
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const certificates = fileURLToPath(new URL("../fixtures/tls", import.meta.url))

/** The password of `root`, and the one of the accounts, longer than a nonce and not only ASCII. */
export const rootPassword = "root secret"
export const accountPassword = "pässword of the tests, 日本 🐬"

/** A version to test. */
export interface LoginServerVersion {
  readonly image: string
  readonly isMariaDb: boolean
  /** What its program needs besides the certificates. */
  readonly args: readonly string[]
}

// Four of them run at the same time, so each one gets little memory.
const small = ["--innodb-buffer-pool-size=32M", "--max-allowed-packet=64M"]
const withPam = ["--plugin-load-add=auth_pam", "--pam-use-cleartext-plugin=ON"]

/** The versions of the spike, TSQL-148: two with long-term support for each engine. */
export const versions: readonly LoginServerVersion[] = [
  {
    image: "mysql:8.4",
    isMariaDb: false,
    args: [...small, "--performance-schema=OFF", "--mysql-native-password=ON"],
  },
  { image: "mysql:9", isMariaDb: false, args: small },
  { image: "mariadb:10.11", isMariaDb: true, args: [...small, ...withPam] },
  { image: "mariadb:11", isMariaDb: true, args: [...small, ...withPam] },
]

/** A server that runs. */
export interface LoginServer {
  readonly version: LoginServerVersion
  readonly port: number
  /** Runs SQL as `root` with the client of the container. Throws on the first error. */
  readonly run: (sql: string) => string
  /** Runs a command in the container, as its `root`. */
  readonly shell: (command: string) => string
  readonly stop: () => void
}

function docker(args: readonly string[], input = ""): { status: number | null; output: string } {
  // Not destructured: scriptc cannot, and this also runs as a native executable.
  const result = spawnSync("docker", [...args], { encoding: "utf8", input })
  return { status: result.status, output: `${result.stdout}${result.stderr}`.trim() }
}

function need(args: readonly string[], input = ""): string {
  const { status, output } = docker(args, input)
  if (status !== 0) {
    throw new Error(`docker ${args[0]} failed: ${output}`)
  }
  return output
}

/** Starts a server of each version. When one does not start, none is left. */
export async function startLoginServers(): Promise<LoginServer[]> {
  const servers: LoginServer[] = []
  const failures: string[] = []
  await Promise.all(
    versions.map(async (version) => {
      try {
        servers.push(await startLoginServer(version))
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error))
      }
    }),
  )
  if (failures.length > 0) {
    for (const server of servers) {
      server.stop()
    }
    throw new Error(failures.join("\n"))
  }
  return servers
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

async function startLoginServer(version: LoginServerVersion): Promise<LoginServer> {
  // When many containers start at once, Docker can run one without publishing its port.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const server = await tryLoginServer(version)
    if (server !== null) {
      return server
    }
  }
  throw new Error(`Docker published no port for ${version.image}, three times in a row.`)
}

/**
 * Starts a server on a free port of 127.0.0.1, and waits until it takes connections. Returns null
 * when Docker published no port for it.
 */
async function tryLoginServer(version: LoginServerVersion): Promise<LoginServer | null> {
  const { image, isMariaDb, args } = version
  const name = `postuisql-login-${crypto.randomUUID().slice(0, 8)}`
  const client = isMariaDb ? "mariadb" : "mysql"
  const pinger = isMariaDb ? "mariadb-admin" : "mysqladmin"
  const stop = () => {
    docker(["rm", "--force", "--volumes", name])
  }
  try {
    need([
      ...["run", "--detach", "--rm", "--name", name],
      ...["--publish", "127.0.0.1:0:3306", "--tmpfs", "/var/lib/mysql"],
      ...["--volume", `${certificates}:/certificates:ro`],
      ...["--env", `MYSQL_ROOT_PASSWORD=${rootPassword}`, image],
      ...["--ssl-ca=/certificates/ca.crt", "--ssl-cert=/certificates/server.crt"],
      ...["--ssl-key=/certificates/server.key", ...args],
    ])
    // Over TCP: while the image prepares its files, the server listens on its socket only.
    const ping = ["exec", name, pinger, "ping", "--host=127.0.0.1", "--silent"]
    const limit = Date.now() + 300_000
    while (docker(ping).status !== 0) {
      if (Date.now() > limit) {
        throw new Error(`${image} did not start: ${docker(["logs", name]).output.slice(-2000)}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    const published = docker(["port", name, "3306/tcp"])
    const port = Number(/:(\d+)$/m.exec(published.output)?.[1] ?? 0)
    if (published.status !== 0 || port === 0) {
      stop()
      return null
    }
    const env = ["--env", `MYSQL_PWD=${rootPassword}`]
    return {
      version,
      port,
      run: (sql) =>
        need(["exec", "--interactive", ...env, name, client, "--user=root", "--batch"], sql),
      shell: (command) => need(["exec", "--user", "root", name, "sh", "-c", command]),
      stop,
    }
  } catch (error) {
    stop()
    throw error
  }
}
