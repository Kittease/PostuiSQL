// What the interface says when sslmode=prefer ends without encryption. `cli-unencrypted.int.test.ts` is
// about the command line.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import { cliProfile } from "./helpers/cli.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject } from "./helpers/interface.ts"
import { listenWithBrokenTls, postgresqlTls } from "./helpers/servers.ts"

const db = createTestDatabase()
const broken = await listenWithBrokenTls(Number(new URL(db.url()).port), postgresqlTls)
const server = { url: db.url(), user: "readonly", readOnly: true }
const project = createTestProject(
  cliProfile("broken", { ...server, port: broken }) + cliProfile("plain", server),
)
writeFileSync(project.pgpass, "*:*:*:readonly:readonly\n", { mode: 0o600 })

/** The text of the screen, without its lines and borders. */
const prose = (screen: string) => screen.replace(/[│\s]+/g, " ")

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`the interface says that it is not encrypted and why, at ${columns}x${rows}`, async (t) => {
    const ui = await project.open({ columns, rows })
    t.after(ui.finish)
    await ui.press("enter")
    assert.match(ui.screen(), /● broken/)
    // The line of the status has room for the start of it.
    assert.match(ui.screen(), /PostuiSQL connected without encryption, which sslmode=require/)
    await ui.press("g", "<")
    assert.match(
      prose(ui.screen()),
      /PostuiSQL connected without encryption, which sslmode=require would refuse\. The connection to 127\.0\.0\.1:\d+ could not be encrypted: .*handshake failure\. Check the TLS settings of the server\./,
    )
  })
}

test("the interface says nothing of a server without TLS", async (t) => {
  const ui = await project.open()
  t.after(ui.finish)
  await ui.press("j", "enter")
  assert.match(ui.screen(), /● plain/)
  await ui.press("g", "<")
  assert.doesNotMatch(ui.screen(), /without encryption/)
})
