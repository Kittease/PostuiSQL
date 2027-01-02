// What PostuiSQL does with a server of PostgreSQL behind an SSH server: the command line, with Node and
// as a native executable, and an export in the interface.
import assert from "node:assert/strict"
import { mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { createTestDatabase } from "./helpers/db.ts"
import { nativeApp } from "./helpers/native-app.ts"
import { checkSshCommands, type Way, writePgpass } from "./helpers/ssh-cli-checks.ts"
import { runInTerminal, withoutTerminal } from "./helpers/terminal.ts"

const db = createTestDatabase()
let directory = ""
const ways: readonly Way[] = [
  ["Node", async () => undefined],
  ["the native executable", () => nativeApp(directory)],
]
// The password of each role of the development server is its name.
const user = "readonly"
const project = await checkSshCommands(
  {
    engine: "postgresql",
    host: "postgres",
    port: 5432,
    database: db.name,
    user,
    env: { PGPASSWORD: user },
  },
  ways,
  `[profiles.same-machine]
host = "localhost"
port = 5432
database = "${db.name}"
user = "${user}"
read_only = true
ssh = "bastion"
`,
)
const { cli, server, env } = project
directory = cli.directory

for (const [name, executable] of ways) {
  test(`a pgpass entry for localhost is not used behind an SSH server, with ${name}`, async () => {
    // Its `localhost` is the server of PostgreSQL itself, as on a machine that has both.
    server.leadLocalhostTo("postgres")
    const command = await executable()
    const query = () =>
      cli.runBeside(
        ["query", "same-machine", "SELECT 1 AS n", "--format=json"],
        { ...env, PGPASSWORD: undefined },
        command,
      )
    writePgpass(cli, [`localhost:5432:*:${user}:of-this-machine`, `*:*:*:${user}:${user}`])
    const found = await query()
    assert.deepEqual([found.status, found.stdout], [0, '[{"n":1}]\n'], found.stderr)

    // The right password, in an entry that is for this machine.
    writePgpass(cli, [`localhost:5432:*:${user}:${user}`])
    const missing = await query()
    assert.deepEqual([missing.status, missing.stdout], [3, ""])
    assert.match(missing.stderr, /^error: .*password/)
    await server.untilNoneRuns()
  })
}

test("the interface exports through the SSH server, and leaves no ssh", {
  skip: withoutTerminal,
}, async () => {
  const executable = await nativeApp(directory)
  const home = join(directory, "interface-home")
  mkdirSync(home)
  const program = runInTerminal([executable, "bastion"], {
    cwd: cli.cwd,
    env: cli.environment({ ...env, HOME: home }),
  })
  await program.waitFor(/● bastion/)
  await program.waitFor(/newsletter_signups/)
  program.type("g2/orders\r\r")
  await program.waitFor(/row 1 of ~?20000/)
  const file = join(directory, "orders.csv")
  program.type(`:export csv ${file}\r`)
  await program.waitFor(/Exported 20,?000 rows/)
  assert.ok(server.running().length > 0)
  program.type("q")
  assert.equal(await program.ended, 0, program.output())
  await server.untilNoneRuns()
  const count = Number(db.psql("SELECT count(*) FROM orders"))
  assert.equal(readFileSync(file, "utf8").trim().split("\n").length, count + 1)
})
