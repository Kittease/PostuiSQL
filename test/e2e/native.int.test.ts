// The native executable, as users run it: in a terminal, on a server. Only a short visit, since the
// other scenarios go everywhere on the same code.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { buildLimit } from "../../scripts/limits.ts"
import { contentOf, createShop } from "../helpers/scenario.ts"
import { runInTerminal, withoutTerminal } from "../helpers/terminal.ts"

const root = fileURLToPath(new URL("../..", import.meta.url))

describe("the native executable in a terminal", { skip: withoutTerminal }, () => {
  const { db, project } = createShop({ readOnly: false })

  test("connects, opens a table and quits", async (t) => {
    // Built here: the one of `npm run build` can be missing, or older than the sources.
    mkdirSync(join(root, "dist"), { recursive: true })
    const directory = mkdtempSync(join(root, "dist", "e2e-"))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const executable = join(directory, "postuisql")
    const build = spawnSync(process.execPath, ["scripts/build.ts", "src/main.ts", executable], {
      cwd: root,
      encoding: "utf8",
      timeout: buildLimit(300_000),
    })
    assert.equal(build.status, 0, build.stdout + build.stderr)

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
