// Runs the command line as its users do: in a process of its own, with profiles in files.
import { execFile, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after } from "node:test"
import { fileURLToPath } from "node:url"

const main = fileURLToPath(new URL("../../src/main.ts", import.meta.url))

/** Changes to the environment of a command. */
export type Env = Record<string, string | undefined>

/** What a command answered. */
export interface CliResult {
  status: number | null
  stdout: string
  stderr: string
}

/** A repository with profiles, and an empty home directory. */
export interface CliProject {
  /** Holds everything below, and is removed after the tests. */
  directory: string
  project: string
  /** The path of the pgpass file, which does not exist. */
  pgpass: string
  /** Where commands run: below the project, whose .postuisql directory is found by going up. */
  cwd: string
  /** The environment of a command, without the password of whoever runs the tests. */
  environment(changes?: Env): Env
  /** Runs the command line with Node. */
  run(args: readonly string[], env?: Env, input?: string): CliResult
  /** Runs another executable the same way. */
  runWith(command: string, args: readonly string[], env?: Env, input?: string): CliResult
  /**
   * The same without blocking this process, for a command that connects to a server of the test. It
   * runs with Node unless `executable` is given.
   */
  runBeside(args: readonly string[], env?: Env, executable?: string): Promise<CliResult>
}

/** Creates a project with the content of its `profiles.toml`. */
export function createCliProject(profiles: string): CliProject {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
  after(() => rmSync(directory, { recursive: true, force: true }))
  const project = join(directory, "project")
  const home = join(directory, "home")
  const pgpass = join(directory, "pgpass")
  const cwd = join(project, ".postuisql")
  mkdirSync(cwd, { recursive: true })
  mkdirSync(home)
  writeFileSync(join(cwd, "profiles.toml"), profiles)

  function environment(changes: Env = {}): Env {
    const env: Env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      PGPASSFILE: pgpass,
      // A busy server can need more than the 10 seconds the program gives it.
      PGCONNECT_TIMEOUT: "60",
      ...changes,
    }
    if (changes.PGPASSWORD === undefined) {
      delete env.PGPASSWORD
    }
    if (changes.DATABASE_URL === undefined) {
      delete env.DATABASE_URL
    }
    return env
  }

  function runWith(command: string, args: readonly string[], env?: Env, input = ""): CliResult {
    const { status, stdout, stderr } = spawnSync(command, args, {
      cwd,
      encoding: "utf8",
      env: environment(env),
      input,
      timeout: 180_000,
    })
    return { status, stdout, stderr }
  }

  function runBeside(args: readonly string[], env?: Env, executable?: string): Promise<CliResult> {
    const [command, all] =
      executable === undefined ? [process.execPath, [main, ...args]] : [executable, args]
    const options = { cwd, env: environment(env), timeout: 180_000 }
    return new Promise((resolve) => {
      const child = execFile(command, all, options, (_error, stdout, stderr) =>
        resolve({ status: child.exitCode, stdout, stderr }),
      )
      child.stdin?.end()
    })
  }

  return {
    directory,
    project,
    pgpass,
    cwd,
    environment,
    run: (args, env, input) => runWith(process.execPath, [main, ...args], env, input),
    runWith,
    runBeside,
  }
}

/** Describes a profile of `profiles.toml`. */
export function cliProfile(
  name: string,
  server: { url: string; user: string; readOnly: boolean; port?: number },
): string {
  const { hostname, port, pathname } = new URL(server.url)
  return `[profiles.${name}]\nhost = "${hostname}"\nport = ${server.port ?? port}\ndatabase = "${pathname.slice(1)}"\nuser = "${server.user}"\nread_only = ${server.readOnly}\n`
}
