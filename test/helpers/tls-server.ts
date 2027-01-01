// A PostgreSQL server with TLS, for what the development server cannot do: it has none, and turning it
// on would encrypt the sessions of everyone who shares it. It is a container of the same image, with
// the certificates of `test/fixtures/tls/`, that a test file has for itself.
import { spawnSync } from "node:child_process"
import { dirname } from "node:path"
import { after, before } from "node:test"
import { type CertificateName, certificate } from "./servers.ts"

/** The superuser of the server, whose password is stored for SCRAM. */
export const tlsServerUser = { user: "ada", password: "pässword of the tests 🐬", database: "shop" }

/**
 * How long the container can live. It only matters when its test is killed, or stops before its end:
 * nothing else would then remove it.
 */
const lifeSeconds = 900

/** How long the server can take to start, or to change: it only catches a hang. */
const limitMs = 60_000

/** A server that runs. Its port is 0 until the tests start. */
export interface TlsServer {
  port: number
  /** Runs SQL as the superuser, without our own client, and returns the rows. */
  readonly run: (sql: string) => string
  /** Gives it another certificate, and waits until new sessions have it. */
  readonly present: (name: CertificateName) => Promise<void>
}

/** Gives the tests of this file a server with TLS. Call it once, at the top of the file. */
export function useTlsServer(): TlsServer {
  const container = `postuisql-tls-${crypto.randomUUID().slice(0, 8)}`
  const { user, password, database } = tlsServerUser
  const run = (sql: string) =>
    need(["exec", container, "psql", "-XqAt", `--username=${user}`, database, `--command=${sql}`])

  const server: TlsServer = {
    port: 0,
    run,
    present: async (name) => {
      const file = `/certificates/${name}`
      run(`ALTER SYSTEM SET ssl_cert_file = '${file}.crt'`)
      run(`ALTER SYSTEM SET ssl_key_file = '/tmp/keys/${name}.key'`)
      run("ALTER SYSTEM SET ssl = on")
      run("SELECT pg_reload_conf()")
      // A session has the settings that the server had when it began.
      await waitFor("The server kept its certificate.", () =>
        run("SHOW ssl_cert_file").includes(file),
      )
    },
  }

  before(async () => {
    // PostgreSQL refuses a key that others can read or that is not its own.
    const start = [
      "install -d -o postgres /tmp/keys",
      "install -o postgres -m 600 /certificates/*.key /tmp/keys",
      `exec timeout ${lifeSeconds} docker-entrypoint.sh "$@"`,
    ].join(" && ")
    need([
      ...["run", "--detach", "--rm", "--name", container, "--memory", "512m"],
      ...["--publish", "127.0.0.1:0:5432", "--tmpfs", "/var/lib/postgresql"],
      ...["--volume", `${dirname(certificate("ca"))}:/certificates:ro`],
      ...["--env", `POSTGRES_USER=${user}`, "--env", `POSTGRES_PASSWORD=${password}`],
      ...["--env", `POSTGRES_DB=${database}`, "--entrypoint", "sh", "postgres:18"],
      // Nothing about TLS here: what is on the command line cannot be changed later.
      ...["-c", start, "sh", "postgres", "-c", "fsync=off", "-c", "shared_buffers=16MB"],
    ])
    // Over TCP: while the image prepares its files, the server listens on its socket only.
    const ready = ["exec", container, "pg_isready", "--host=127.0.0.1", `--username=${user}`]
    await waitFor("The server with TLS did not start.", () => docker(ready).status === 0)
    server.port = Number(/:(\d+)\s*$/.exec(need(["port", container, "5432/tcp"]))?.[1] ?? 0)
    if (server.port === 0) {
      throw new Error("Docker published no port for the server with TLS. Run the test again.")
    }
    await server.present("server")
  })
  after(() => {
    docker(["rm", "--force", "--volumes", container])
  })
  return server
}

interface End {
  readonly status: number | null
  readonly output: string
}

function docker(args: readonly string[]): End {
  // Not destructured: scriptc cannot, and this also runs as a native executable.
  const result = spawnSync("docker", [...args], { encoding: "utf8" })
  return { status: result.status, output: `${result.stdout}${result.stderr}`.trim() }
}

function need(args: readonly string[]): string {
  const { status, output } = docker(args)
  if (status !== 0) {
    throw new Error(`docker ${args[0]} failed: ${output}`)
  }
  return output
}

async function waitFor(failure: string, isDone: () => boolean): Promise<void> {
  const limit = Date.now() + limitMs
  while (!isDone()) {
    if (Date.now() > limit) {
      throw new Error(failure)
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 200)
    })
  }
}
