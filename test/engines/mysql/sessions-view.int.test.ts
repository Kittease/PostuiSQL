// `:sessions` on two versions of MySQL and two of MariaDB, which tell less than PostgreSQL: neither
// when a session started nor what it ran last, and not always who holds a lock.
// Not run natively: the interface is compared natively by test/programs/ui/sessions.ts.
import assert from "node:assert/strict"
import { globSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import type { Connection } from "../../../src/core/index.ts"
import { readValue } from "../../helpers/connection.ts"
import { createTestProject, type TestInterface } from "../../helpers/interface.ts"
import {
  type LoginServer,
  onEach,
  rootPassword,
  useLoginServers,
} from "../../helpers/login-servers.ts"
import { runCommand, screenSizes } from "../../helpers/scenario.ts"
import { goTo, labelOf, rowOf, until } from "../../helpers/sessions-view.ts"
import { withSubject } from "./subject.ts"

const servers = useLoginServers((server) => {
  server.run(`
    CREATE DATABASE shop;
    CREATE TABLE shop.notes (id INT PRIMARY KEY, label VARCHAR(40));
    INSERT INTO shop.notes VALUES (1, 'a');
  `)
})

const project = createTestProject("")
process.env.MYSQL_PWD = rootPassword

const write = "UPDATE notes SET label = 'c' WHERE id = 1"

/** Starts a statement that waits. When the test fails before it ends, only that failure is told. */
function start(connection: Connection, sql: string): Promise<unknown> {
  const running = connection.query(sql)
  running.catch(() => {})
  return running
}

/** Opens the interface on each server at each size, connected, and closes it after `check`. */
async function onEachScreen(
  check: (ui: TestInterface, server: LoginServer, columns: number) => Promise<void>,
): Promise<void> {
  const profiles = servers.map(({ port, version }, index) => {
    const engine = version.isMariaDb ? "mariadb" : "mysql"
    return `[profiles.s${index}]\nengine = "${engine}"\nhost = "localhost"\nport = ${port}\ndatabase = "shop"\nuser = "root"\nsslmode = "require"\nallow_cleartext_password = true\n`
  })
  writeFileSync(project.profiles, profiles.join("\n"))
  for (const size of screenSizes) {
    await onEach(servers, async (server) => {
      const ui = await project.open(size)
      try {
        await ui.press(...servers.slice(0, servers.indexOf(server)).map(() => "j"), "enter")
        assert.equal(ui.app.state.session.connection?.target.port, server.port, ui.screen())
        await check(ui, server, size.columns)
      } finally {
        await ui.finish()
      }
    })
  }
}

test("it opens while a statement runs, and shows who waits", () =>
  onEachScreen(async (ui, server, columns) => {
    const { connection } = ui.app.state.session
    assert.ok(connection !== null)
    await withSubject(server, ({ connection: holder }) =>
      withSubject(server, async ({ connection: waiter }) => {
        const hasDetails = (await readValue(holder, "SELECT @@performance_schema")) === "1"
        const isNamed = server.version.isMariaDb || hasDetails
        await holder.query("BEGIN")
        await holder.query(write)
        const waiting = start(waiter, write)
        // The connection of the user is busy, and cannot answer.
        const sleeping = connection.query("SELECT SLEEP(600)").catch(() => {})
        ui.terminal.press(":")
        ui.terminal.type("sessions")
        ui.terminal.press("enter")
        const waits = isNamed ? `waits for ${holder.sessionId} ` : "waits for a lock "
        await until(ui, "the waiting session is not shown", () =>
          labelOf(ui, waiter).includes(waits),
        )
        assert.match(labelOf(ui, connection), /running .*SLEEP/)
        assert.equal(labelOf(ui, connection).includes("(you)"), columns === 160)
        const own = ui.app.state.sessions?.own ?? null
        assert.ok(own !== null)
        assert.equal(rowOf(ui, own), undefined)
        goTo(ui, waiter)
        assert.match(ui.screen(), /UPDATE notes SET label = 'c' WHERE id = 1/)
        assert.match(ui.screen(), isNamed ? /waits for a lock that \d+ holds/ : /waits for a lock /)
        assert.doesNotMatch(ui.screen(), /connected .* ago|null|NaN/)

        goTo(ui, holder)
        assert.match(labelOf(ui, holder), /in transaction +\d+ (?:s|min)$/)
        assert.match(ui.screen(), /runs nothing/)
        assert.doesNotMatch(ui.screen(), /ran this last/)
        await ui.press("y")
        assert.equal(ui.clipboard.text, "")
        // Another message can be in front of it on the screen.
        assert.match(
          JSON.stringify(ui.app.state.messages.log.messages),
          new RegExp(`There is no statement to take from session ${holder.sessionId}\\.`),
        )

        await holder.query("ROLLBACK")
        await waiting
        // Nobody presses a key: the list is read again.
        await until(ui, "the session still waits", () => / idle /.test(labelOf(ui, waiter)))
        await connection.cancel()
        await sleeping
        await ui.press("q")
        assert.equal(own.closed, true)
        assert.equal(connection.closed, false)
      }),
    )
  }))

test("a password of another session is nowhere", () =>
  onEachScreen(async (ui, server) => {
    const secret = "pw-of-nobody"
    await withSubject(server, ({ connection: holder }) =>
      withSubject(server, async ({ connection: other }) => {
        // A statement is only in the list while it runs, so one waits and the other one sleeps.
        await holder.query("FLUSH TABLES WITH READ LOCK")
        const creating = start(other, `CREATE USER nobody IDENTIFIED BY '${secret}'`)
        const sleeping = start(holder, `SELECT SLEEP(600), 'mysql://ada:${secret}@db/shop'`)
        await runCommand(ui, "sessions")
        await until(
          ui,
          "the statements are not in the list",
          () =>
            labelOf(ui, other).includes("waits for a lock ") &&
            labelOf(ui, holder).includes(" running "),
        )
        const isHidden = /\(hidden: it seems to hold a password\)/
        const check = () => {
          assert.ok(!ui.screen().includes(secret), ui.screen())
          assert.ok(!ui.clipboard.text.includes(secret))
          assert.ok(!ui.app.state.editor.vim.buffer.text.includes(secret))
          assert.ok(!JSON.stringify(ui.app.state.messages.log.messages).includes(secret))
        }
        goTo(ui, other)
        // MySQL takes the password out of this one itself: `IDENTIFIED BY <secret>`.
        const isTaken = !server.version.isMariaDb && ui.screen().includes("BY <secret>")
        assert.ok(isTaken || isHidden.test(labelOf(ui, other)), ui.screen())
        await ui.press("y")
        check()
        // No server changes what is in a string.
        ui.clipboard.text = ""
        goTo(ui, holder)
        assert.match(labelOf(ui, holder), isHidden)
        await ui.press("y")
        await ui.press("enter")
        assert.ok(ui.app.state.sessions !== null)
        assert.equal(ui.clipboard.text, "")
        check()
        await ui.press("q")
        await holder.cancel()
        await sleeping.catch(() => {})
        await holder.query("UNLOCK TABLES")
        await creating
        await other.query("DROP USER nobody")
      }),
    )
    const files = globSync("**/*", { cwd: project.directory, withFileTypes: true })
    for (const file of files.filter((entry) => entry.isFile())) {
      const text = readFileSync(join(file.parentPath, file.name), "utf8")
      assert.ok(!text.includes(secret), file.name)
    }
  }))
