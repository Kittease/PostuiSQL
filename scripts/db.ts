// Prepares the development server: node scripts/db.ts up | reset | template
import { spawnSync } from "node:child_process"
import {
  cloneSeed,
  databaseExists,
  databaseUrl,
  dropStaleDatabases,
  ensureTemplate,
  resetDatabase,
} from "./database.ts"

/** The database to explore by hand. Tests never use it. */
const development = "shop"

function up() {
  const { status, error } = spawnSync("docker", ["compose", "up", "--detach", "--wait"], {
    stdio: "inherit",
  })
  if (error) {
    throw new Error("Docker is not installed or not on the PATH. Install it, then try again.")
  }
  if (status !== 0) {
    throw new Error("The server did not start. Docker's message above says why.")
  }
  ensureTemplate()
  if (!databaseExists(development)) {
    cloneSeed(development)
  }
  console.log(`Ready: ${databaseUrl(development)}`)
}

const commands: Record<string, () => void> = {
  up,
  reset() {
    resetDatabase(development)
    console.log(`Restored: ${databaseUrl(development)}`)
  },
  /** Runs before the integration tests, which clone the template in parallel. */
  template() {
    dropStaleDatabases()
    ensureTemplate()
  },
}

const command = commands[process.argv[2] ?? ""]
if (!command) {
  console.error(`Usage: node scripts/db.ts ${Object.keys(commands).join(" | ")}`)
  process.exit(2)
}
try {
  command()
} catch (error) {
  const { message, cause } = error as Error
  console.error(cause instanceof Error ? `${message}: ${cause.message}` : message)
  process.exit(1)
}
