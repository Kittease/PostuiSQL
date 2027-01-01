// The native executable, as users run it: in a terminal, on a server. Only a short visit, since the
// other scenarios go everywhere on the same code.
import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"
import { nativeApp } from "../helpers/native-app.ts"
import { contentOf, createShop } from "../helpers/scenario.ts"
import { runInTerminal, withoutTerminal } from "../helpers/terminal.ts"

describe("the native executable in a terminal", { skip: withoutTerminal }, () => {
  const { db, project } = createShop({ readOnly: false })

  test("connects, opens a table and quits", async () => {
    // Not the one of `npm run build`, which can be missing, or older than the sources.
    const executable = await nativeApp(project.directory)
    const seed = contentOf(db)
    const home = join(project.directory, "home")
    mkdirSync(home)
    const env = {
      ...process.env,
      HOME: home,
      PGPASSFILE: project.pgpass,
      // A busy server can need more than the 10 seconds the program gives it.
      PGCONNECT_TIMEOUT: "60",
    }
    const program = runInTerminal([executable], { cwd: project.directory, env })
    await program.waitFor(/○ shop/)
    program.type("\r")
    await program.waitFor(/● shop/)
    await program.waitFor(/newsletter_signups/)
    program.type("g2/orders\r\r")
    await program.waitFor(/SELECT \* FROM public\.orders;/)
    await program.waitFor(/row 1 of ~?20000/)
    program.type("q")
    assert.equal(await program.ended, 0, program.output())
    assert.deepEqual(contentOf(db), seed)
  })
})
