// What the command line says when sslmode=prefer ends without encryption, on the development servers of
// MySQL and MariaDB. Both offer TLS.
import assert from "node:assert/strict"
import { test } from "node:test"
import type { DevelopmentServer } from "../../../scripts/servers.ts"
import { cliProfile, createCliProject } from "../../helpers/cli.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { listenWithBrokenTls, mysqlTls } from "../../helpers/servers.ts"

/** Declares the tests of a server. */
export function checkUnencrypted(server: DevelopmentServer): void {
  const db = createDatabaseOn(server)

  test("a TLS handshake that fails is told once on stderr", async () => {
    const broken = await listenWithBrokenTls(Number(new URL(db.url).port), mysqlTls)
    const to = { url: db.url, user: "postuisql", readOnly: false }
    // MySQL can ask for the password itself when nothing is encrypted.
    const rest = `engine = "${server.engine}"\nallow_cleartext_password = true\n`
    const cli = createCliProject(
      `${cliProfile("encrypted", to)}${rest}${cliProfile("broken", { ...to, port: broken })}${rest}`,
    )
    const run = (profile: string) =>
      cli.runBeside(["query", profile, "SELECT 1 AS n", "--format=json"], {
        MYSQL_PWD: "postuisql",
      })

    const encrypted = await run("encrypted")
    assert.deepEqual([encrypted.status, encrypted.stdout], [0, '[{"n":1}]\n'], encrypted.stderr)
    assert.doesNotMatch(encrypted.stderr, /without encryption/)

    const told = await run("broken")
    assert.deepEqual([told.status, told.stdout], [0, encrypted.stdout], told.stderr)
    const lines = told.stderr.split("\n").filter((line) => /connected without/.test(line))
    assert.equal(lines.length, 1, told.stderr)
    assert.match(
      lines[0] ?? "",
      /^warning: PostuiSQL connected without encryption, which sslmode=require would refuse\. The connection to 127\.0\.0\.1:\d+ could not be encrypted: .*handshake/,
    )
  })
}
