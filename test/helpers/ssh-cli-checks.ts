// What the command line does through a real SSH server, whatever the engine of the database behind it.
import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { type CliProject, type CliResult, createCliProject, type Env } from "./cli.ts"
import { passphrase, type SshTestServer, startSshServer } from "./ssh-server.ts"

/** A database whose host only exists behind the SSH server. */
export interface HiddenDatabase {
  readonly engine: string
  /** Its name and its port in `docker-compose.yml`. */
  readonly host: string
  readonly port: number
  readonly database: string
  readonly user: string
  /** What gives the password to a command. */
  readonly env: Env
}

/** A way to run PostuiSQL: its name for the tests, and its executable, or undefined for Node. */
export type Way = readonly [name: string, executable: () => Promise<string | undefined>]

/** What the tests of an engine can add to. */
export interface SshProject {
  readonly cli: CliProject
  readonly server: SshTestServer
  /** The environment where `ssh` is the one of the test. */
  readonly env: Env
}

/** A profile behind a name of `SshTestServer`, which is also its own name unless another is given. */
function profileOf(
  { engine, host, port, database, user }: HiddenDatabase,
  ssh: string,
  changes: { name?: string; host?: string; port?: number } = {},
): string {
  return `[profiles.${changes.name ?? ssh}]
engine = "${engine}"
host = "${changes.host ?? host}"
port = ${changes.port ?? port}
database = "${database}"
user = "${user}"
read_only = true
ssh = "${ssh}"
`
}

/** The sentence of each refusal, after `error: `. */
function refusals({ host, port }: HiddenDatabase): readonly (readonly [string, string])[] {
  const once = (name: string) => `Run \`ssh ${name}\` once in a terminal`
  const login = (name: string) =>
    `${name} refused the login. ${once(name)} to see what it asks, or add your key to the agent with \`ssh-add\`.`
  return [
    ["closed", "closed does not answer. Check its address, its port and your network."],
    [
      "nowhere.invalid",
      "ssh does not know nowhere.invalid. Check the name in the profile, or add it to ~/.ssh/config.",
    ],
    [
      "stranger",
      `ssh does not know the key of stranger yet. ${once("stranger")} to check the key, then try again.`,
    ],
    [
      "changed",
      "The key of changed is not the one that ssh knows. Another machine may be answering. Ask who runs it before you remove the old key with `ssh-keygen -R`.",
    ],
    ["denied", login("denied")],
    ["locked", login("locked")],
    ["prohibited", `prohibited does not allow tunnels to ${host}:${port}. Ask who runs it.`],
    [
      "far",
      `bastion cannot reach ${host}:1. The host and the port are those that the SSH server sees.`,
    ],
  ]
}

/** Declares the tests of an engine, once for each way to run PostuiSQL. */
export async function checkSshCommands(
  database: HiddenDatabase,
  ways: readonly Way[],
  moreProfiles = "",
): Promise<SshProject> {
  const server = await startSshServer()
  const names = ["bastion", "closed", "stranger", "changed", "denied", "locked", "prohibited"]
  const cli = createCliProject(
    [
      ...names.map((name) => profileOf(database, name)),
      profileOf(database, "nowhere.invalid", { name: '"nowhere.invalid"' }),
      profileOf(database, "bastion", { name: "far", port: 1 }),
      moreProfiles,
    ].join(""),
  )
  const env: Env = { ...database.env, PATH: `${server.bin}:${process.env.PATH}` }
  const secrets = [passphrase, ...Object.values(database.env).map(String)]

  /** A command prints neither the passphrase of a key nor the password of the database. */
  const checkSecrets = ({ stdout, stderr }: CliResult) => {
    for (const secret of secrets) {
      assert.ok(!(stdout + stderr).includes(secret), "a secret was printed")
    }
  }

  for (const [name, executable] of ways) {
    test(`a query goes through the SSH server, and leaves no ssh, with ${name}`, async () => {
      const args = ["query", "bastion", "SELECT 1 AS n", "--format=json"]
      const result = await cli.runBeside(args, env, await executable())
      assert.deepEqual([result.status, result.stdout], [0, '[{"n":1}]\n'], result.stderr)
      checkSecrets(result)
      await server.untilNoneRuns()
    })

    test(`each refusal ends with 3 and says why, with ${name}`, async () => {
      const command = await executable()
      const expected = refusals(database)
      const results = await Promise.all(
        expected.map(([profile]) =>
          cli.runBeside(["query", profile, "SELECT 1 AS n"], env, command),
        ),
      )
      for (const [index, result] of results.entries()) {
        const [profile, sentence] = expected[index] ?? []
        assert.deepEqual(result, { status: 3, stdout: "", stderr: `error: ${sentence}\n` }, profile)
        checkSecrets(result)
      }
      await server.untilNoneRuns()
    })

    test(`a machine without ssh is told, with ${name}`, async () => {
      const empty = join(cli.directory, "empty")
      mkdirSync(empty, { recursive: true })
      const args = ["query", "bastion", "SELECT 1 AS n"]
      const result = await cli.runBeside(args, { ...env, PATH: empty }, await executable())
      assert.deepEqual(result, {
        status: 3,
        stdout: "",
        stderr:
          "error: The ssh program was not found. Install OpenSSH, or remove the SSH server of the profile.\n",
      })
    })
  }
  return { cli, server, env }
}

/** Writes the pgpass file of a project. */
export function writePgpass({ pgpass }: CliProject, lines: readonly string[]): void {
  writeFileSync(pgpass, lines.map((line) => `${line}\n`).join(""), { mode: 0o600 })
}
