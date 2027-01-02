// `:sessions` on a real server, through the real services. Each test only looks at the sessions that it
// opened itself, and stops none: the server is shared.
import assert from "node:assert/strict"
import { globSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import type { Connection } from "../src/core/index.ts"
import { goToId } from "../src/ui/components/list.ts"
import { connectionsTo } from "./helpers/connection.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"
import { runCommand, screenSizes } from "./helpers/scenario.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const project = createTestProject(
  `[profiles.shop]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\n`,
)
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })
const { targetWith, withConnection } = connectionsTo(db)

/** Waits until something is true: the view reads again by itself. */
async function until(ui: TestInterface, what: string, isTrue: () => boolean): Promise<void> {
  const end = Date.now() + 60_000
  while (!isTrue()) {
    assert.ok(Date.now() < end, `${what}\n${ui.screen()}`)
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20)
    })
    ui.terminal.settle()
  }
}

/** The row of a session in the view, or undefined. */
const rowOf = (ui: TestInterface, { sessionId }: Connection) =>
  ui.app.state.sessions?.list.items.find(({ id }) => id.startsWith(`${sessionId} `))

/** Puts the cursor on a session. A search could find its number in another one of the server. */
function goTo(ui: TestInterface, connection: Connection): void {
  const list = ui.app.state.sessions?.list
  const row = rowOf(ui, connection)
  assert.ok(list !== undefined && row !== undefined)
  goToId(list, row.id)
  ui.app.redraw()
  ui.terminal.settle()
}

for (const size of screenSizes) {
  const name = `${size.columns}x${size.rows}`

  test(`it opens while a statement runs, and shows who waits for whom, at ${name}`, async (t) => {
    const ui = await project.open(size)
    t.after(ui.finish)
    await ui.press("enter")
    const { connection } = ui.app.state.session
    assert.ok(connection !== null)
    await withConnection(targetWith(), (holder) =>
      withConnection(targetWith(), async (waiter) => {
        await holder.query("BEGIN; UPDATE products SET price = price WHERE id = 1")
        const waiting = waiter.query("UPDATE products SET price = price WHERE id = 1")
        // The connection of the user is busy, and cannot answer.
        const sleeping = connection.query("SELECT pg_sleep(600)").catch(() => {})
        ui.terminal.press(":")
        ui.terminal.type("sessions")
        ui.terminal.press("enter")
        await until(ui, "the waiting session is not shown", () =>
          (rowOf(ui, waiter)?.label ?? "").includes(`waits for ${holder.sessionId}`),
        )
        assert.match(rowOf(ui, connection)?.label ?? "", /running .*pg_sleep/)
        const own = ui.app.state.sessions?.own ?? null
        assert.ok(own !== null)
        assert.equal(rowOf(ui, own), undefined)
        goTo(ui, waiter)
        assert.match(ui.screen(), /UPDATE products SET price = price WHERE id = 1/)
        await holder.query("ROLLBACK")
        await waiting
        // Nobody presses a key: the list is read again.
        await until(ui, "the session still waits", () =>
          (rowOf(ui, waiter)?.label ?? "").includes(" idle "),
        )
        await connection.cancel()
        await sleeping
        await ui.press("q")
        assert.equal(own.closed, true)
        assert.equal(connection.closed, false)
      }),
    )
  })

  test(`a password of another session is nowhere, at ${name}`, async (t) => {
    const ui = await project.open(size)
    t.after(ui.finish)
    await ui.press("enter")
    await withConnection(targetWith(), async (other) => {
      const secret = "pw-of-nobody"
      // No such role: the server refuses it, and still shows it as the last statement.
      const sql = `ALTER ROLE "nobody_${db.name}" PASSWORD '${secret}'`
      await assert.rejects(other.query(sql))
      await runCommand(ui, "sessions")
      goTo(ui, other)
      assert.match(ui.screen(), /\(hidden: it seems to hold a password\)/)
      await ui.press("y")
      await ui.press("enter")
      assert.ok(ui.app.state.sessions !== null)
      assert.ok(!ui.screen().includes(secret))
      assert.equal(ui.clipboard.text, "")
      assert.ok(!ui.app.state.editor.vim.buffer.text.includes(secret))
      assert.ok(!JSON.stringify(ui.app.state.messages.log.messages).includes(secret))
      await ui.press("q")
    })
    const files = globSync("**/*", { cwd: project.directory, withFileTypes: true })
    for (const file of files.filter((entry) => entry.isFile())) {
      const text = readFileSync(join(file.parentPath, file.name), "utf8")
      assert.ok(!text.includes("pw-of-nobody"), file.name)
    }
  })
}

test("the processes of the server are shown with a key, and hidden again", async (t) => {
  const ui = await project.open()
  t.after(ui.finish)
  await ui.press("enter")
  await runCommand(ui, "sessions")
  const hasServer = () =>
    ui.app.state.sessions?.list.items.some(({ id }) =>
      ui.app.state.sessions?.rows.some((row) => row.id === id && row.session.origin !== "client"),
    )
  assert.equal(hasServer(), false)
  await ui.press(".")
  assert.equal(hasServer(), true)
  await ui.press(".")
  assert.equal(hasServer(), false)
})
