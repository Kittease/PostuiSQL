// Runs PostuiSQL as its users do, in a terminal: on the name of a profile, on a URL, then without
// anything, and on the URL of the project. Each time, what is left on the disk is checked.
import assert from "node:assert/strict"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { cliProfile, createCliProject } from "./helpers/cli.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { runInTerminal, withoutTerminal } from "./helpers/terminal.ts"

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url))
const db = createTestDatabase()
const url = db.url("readonly")
const { hostname, port } = new URL(url)
const project = createCliProject(
  cliProfile("other", { url, user: "readonly", readOnly: true }) +
    cliProfile("seed", { url, user: "readonly", readOnly: true }),
)
const sessionFile = join(project.directory, "home", ".postuisql", "state", "session.json")

/** Opens the interface with these arguments, waits for `shown`, and quits. */
async function openAndQuit(args: readonly string[], shown: RegExp, password?: string) {
  const env = project.environment(password === undefined ? {} : { PGPASSWORD: password })
  const program = runInTerminal([process.execPath, main, ...args], { cwd: project.cwd, env })
  await program.waitFor(shown)
  program.type("q")
  assert.equal(await program.ended, 0, program.output())
  return program.output()
}

/** Every file of the project and of the home directory. */
function filesLeft(): string[] {
  return readdirSync(project.directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
}

test("each form of the command line", { skip: withoutTerminal }, async () => {
  await openAndQuit(["seed"], /● .*seed/, "readonly")
  const session = readFileSync(sessionFile, "utf8")
  assert.deepEqual(JSON.parse(session), {
    profile: { scope: "repo", name: "seed" },
    repository: project.cwd,
    table: null,
  })

  const output = await openAndQuit(
    [url],
    new RegExp(`readonly@${hostname}:${port}/${db.name} · PostgreSQL`),
  )
  assert.match(output, new RegExp(`${hostname}/${db.name}`))
  assert.equal(readFileSync(sessionFile, "utf8"), session)
  assert.deepEqual(filesLeft(), [sessionFile, join(project.cwd, "profiles.toml")].sort())

  await openAndQuit([], /not connected[\s\S]*○ .*seed/)
})

test("DATABASE_URL, of the environment then of a .env file above", {
  skip: withoutTerminal,
}, async () => {
  const { password } = new URL(url)
  assert.notEqual(password, "")
  const empty = createCliProject("")
  const cwd = join(empty.project, "api")
  mkdirSync(cwd)
  const envFile = join(empty.project, ".env")

  /** Opens the interface without an argument, connects to what is offered, and quits. */
  async function connectAndQuit(name: string, changes: Record<string, string>): Promise<void> {
    const env = empty.environment(changes)
    const program = runInTerminal([process.execPath, main], { cwd, env })
    await program.waitFor(new RegExp(`${name} leads to readonly@${hostname}`))
    program.type("\r")
    await program.waitFor(new RegExp(`readonly@${hostname}:${port}/${db.name} · PostgreSQL`))
    program.type("q")
    assert.equal(await program.ended, 0, program.output())
    // The role has its own name as password: only a part of the URL tells that it was shown.
    assert.doesNotMatch(program.output(), new RegExp(`:${password}@`))
  }

  await connectAndQuit("DATABASE_URL", { DATABASE_URL: url })
  writeFileSync(envFile, `# local\nexport DATABASE_URL="${url}"\n`)
  await connectAndQuit("\\.\\./\\.env", {})

  const left = readdirSync(empty.directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
  assert.deepEqual(left.sort(), [envFile, join(empty.cwd, "profiles.toml")].sort())
})
