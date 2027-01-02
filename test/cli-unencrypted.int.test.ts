// What the command line says when sslmode=prefer ends without encryption, with Node and as a native
// executable.
import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { cliProfile, createCliProject } from "./helpers/cli.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { nativeApp } from "./helpers/native-app.ts"
import { listenWithBrokenTls, postgresqlTls } from "./helpers/servers.ts"

const db = createTestDatabase()
const broken = await listenWithBrokenTls(Number(new URL(db.url()).port), postgresqlTls)
const server = { url: db.url(), user: "readonly", readOnly: true }
const cli = createCliProject(
  cliProfile("plain", server) +
    cliProfile("broken", { ...server, port: broken }) +
    `${cliProfile("strict", { ...server, port: broken })}sslmode = "require"\n`,
)
mkdirSync(join(cli.cwd, "reports"))
writeFileSync(
  join(cli.cwd, "reports", "two.toml"),
  'title = "Two"\n[[blocks]]\nsql = "SELECT 1 AS n"\ntype = "table"\n[[blocks]]\nsql = "SELECT 2 AS n"\ntype = "table"\n',
)

/** All that stderr has: one line, which says why on the way. */
const warning =
  /^warning: PostuiSQL connected without encryption, which sslmode=require would refuse\. The connection to 127\.0\.0\.1:\d+ could not be encrypted: [^\n]*handshake[^\n]*\. Check the TLS settings of the server\.\n$/

for (const isNative of [false, true]) {
  const how = isNative ? "the native executable" : "Node"
  const run = async (args: readonly string[]) =>
    cli.runBeside(
      args,
      { PGPASSWORD: "readonly" },
      isNative ? await nativeApp(cli.directory) : undefined,
    )

  test(`a handshake that fails is told once on stderr, with ${how}`, async () => {
    for (const command of [
      ["query", "PROFILE", "SELECT 1 AS n", "--format=json"],
      ["schema", "list", "PROFILE", "--schema=audit", "--format=csv"],
      ["reports", "run", "two", "--profile=PROFILE", "--format=json"],
    ]) {
      const on = (profile: string) => run(command.map((word) => word.replace("PROFILE", profile)))
      const plain = await on("plain")
      // This server has no TLS at all: nothing was lost, so nothing is said.
      assert.deepEqual([plain.status, plain.stderr], [0, ""])
      assert.notEqual(plain.stdout, "")
      const told = await on("broken")
      assert.match(told.stderr, warning)
      assert.deepEqual([told.status, told.stdout], [0, plain.stdout])
    }
  })

  test(`sslmode=require refuses it, with ${how}`, async () => {
    const { status, stdout, stderr } = await run(["query", "strict", "SELECT 1"])
    assert.deepEqual([status, stdout], [3, ""])
    assert.match(stderr, /^error: .*could not be encrypted/)
    assert.doesNotMatch(stderr, /without encryption/)
  })
}
