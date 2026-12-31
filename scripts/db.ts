// Prepares a development server: node scripts/db.ts up | reset | template [<engine>]
//
// The engine is PostgreSQL unless given, by its id. Only its server is started or changed.
import { spawnSync } from "node:child_process"
import { type DevelopmentServer, serverOf } from "./servers.ts"

/** The database to explore by hand. Tests never use it. */
const development = "shop"

function start(service: string): void {
  // Naming the service also starts one that is behind a profile, and leaves the others alone.
  const args = ["compose", "up", "--detach", "--wait", service]
  const { status, error } = spawnSync("docker", args, { stdio: "inherit" })
  if (error) {
    throw new Error("Docker is not installed or not on the PATH. Install it, then try again.")
  }
  if (status !== 0) {
    throw new Error("The server did not start. Docker's message above says why.")
  }
}

const commands: Record<string, (server: DevelopmentServer) => void> = {
  up(server) {
    if (server.service !== null) {
      start(server.service)
    }
    server.load()
    if (!server.exists(development)) {
      server.clone(development)
    }
    console.log(`Ready: ${server.url(development)}`)
  },
  reset(server) {
    server.load()
    server.drop(development)
    server.clone(development)
    console.log(`Restored: ${server.url(development)}`)
  },
  /** Runs before the integration tests, which clone the template in parallel. */
  template(server) {
    server.clean()
    server.load()
  },
}

const [name = "", engine = "postgresql", ...rest] = process.argv.slice(2)
const command = commands[name]
if (!command || rest.length > 0) {
  console.error(`Usage: node scripts/db.ts ${Object.keys(commands).join(" | ")} [<engine>]`)
  process.exit(2)
}
try {
  command(serverOf(engine))
} catch (error) {
  const { message, cause } = error as Error
  console.error(cause instanceof Error ? `${message}: ${cause.message}` : message)
  process.exit(1)
}
