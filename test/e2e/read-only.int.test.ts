// A profile that is read-only: everything can be read, and every way to write is refused.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"
import type { TestInterface } from "../helpers/interface.ts"
import {
  contentOf,
  createShop,
  mainText,
  openFromSchema,
  runCommand,
  scenarioLimit,
  screenSizes,
  statusLine,
  writeSql,
} from "../helpers/scenario.ts"

const cannot = (what: string) =>
  `This profile is read-only: cannot execute ${what} in a read-only transaction.`

/** Statements that write, or that would let the next one write, and what is said about each. */
const refusedStatements: readonly (readonly [sql: string, message: string])[] = [
  ["update public.orders set total = 0 where id = 1", cannot("UPDATE")],
  // Neither asks first, as it would on another profile.
  ["delete from public.orders", cannot("DELETE")],
  ["truncate public.orders cascade", cannot("TRUNCATE TABLE")],
  ["insert into public.orders (customer_id, total) values (1, 2)", cannot("INSERT")],
  ["drop table public.orders cascade", cannot("DROP TABLE")],
  ["create table public.mine (id int)", cannot("CREATE TABLE")],
  ["select nextval('public.orders_id_seq')", cannot("nextval()")],
  [
    "with gone as (delete from public.orders returning id)\nselect count(*) from gone",
    cannot("SELECT"),
  ],
  ["do $$ begin delete from public.orders; end $$", cannot("DELETE")],
  [
    "begin read write;\ndelete from public.orders;\ncommit;",
    "Statement 1 of 3: A transaction that can write is refused here, where statements can only read. Remove it to run the rest.",
  ],
  [
    "set default_transaction_read_only = off;\ndelete from public.orders;",
    "Statement 1 of 2: Changing default_transaction_read_only is refused here, where statements can only read. Remove it to run the rest.",
  ],
  [
    "select set_config('transaction_read_only', 'off', false);\ndelete from public.orders;",
    "Statement 1 of 2: transaction read-write mode must be set before any query",
  ],
]

const lastMessage = (ui: TestInterface) => ui.app.state.notifications.at(0)?.message

/** Checks that what was just pressed was refused because of the profile, then forgets the message. */
async function expectRefused(ui: TestInterface, what: string): Promise<void> {
  const { state } = ui.app
  assert.equal(
    lastMessage(ui),
    "This profile is read-only. Connect with another one to edit.",
    what,
  )
  assert.match(statusLine(ui), /This profile is read-only\./)
  assert.deepEqual([state.cellEditor, state.review, state.dialogs], [null, null, []], what)
  assert.deepEqual(state.queue.changes, [], what)
  await ui.press("escape")
  assert.equal(lastMessage(ui), undefined, what)
}

for (const { columns, rows } of screenSizes) {
  describe(`a read-only profile at ${columns}x${rows}`, () => {
    // Its role can write: only the profile prevents it.
    const { db, project } = createShop({ readOnly: true })

    test("refuses every write", { timeout: scenarioLimit }, async (t) => {
      const seed = contentOf(db)
      const ui = await project.open({ columns, rows })
      t.after(ui.finish)
      const { state } = ui.app
      await ui.press("enter")
      assert.match(statusLine(ui), /shop {3}READ-ONLY/)

      // The rows are read, filtered and sorted as on any profile.
      await openFromSchema(ui, "orders")
      await ui.press("j", "2", "l", "f")
      await ui.press("l", "s")
      assert.match(mainText(ui), /WHERE status = 'paid' 2 ORDER BY total;/)
      const total = db.psql("SELECT min(total) FROM orders WHERE status = 'paid'")
      assert.match(ui.screen(), new RegExp(` → +paid +${total.replace(".", "\\.")} `))

      // The keys, the clicks and the commands that change rows. TSQL-73 adds o, p and dd.
      for (const key of ["i", "enter"]) {
        await ui.press(key)
        await expectRefused(ui, key)
      }
      // The mouse too: a double click on a status, in a row of the grid.
      const lines = ui.terminal.screen()
      const y = lines.findIndex((line) => / → +paid /.test(line))
      const x = lines[y]?.indexOf("paid") ?? -1
      assert.ok(x > 0, ui.screen())
      ui.terminal.click(x, y)
      ui.terminal.click(x, y)
      await ui.settle()
      await expectRefused(ui, "a double click")
      const file = join(project.directory, "orders.csv")
      writeFileSync(file, "customer_id,total\n1,2\n")
      for (const command of [`import ${file}`, "w"]) {
        await runCommand(ui, command)
        await expectRefused(ui, command)
      }
      await ui.press("g", "3", "a")
      await expectRefused(ui, "a")

      // Statements typed in the SQL panel.
      for (const [sql, message] of refusedStatements) {
        await writeSql(ui, sql)
        await runCommand(ui, "run")
        assert.deepEqual(state.dialogs, [], sql)
        assert.equal(state.run.failure?.message, message, sql)
        assert.ok(mainText(ui).includes(message), ui.screen())
        await ui.press("escape")
      }
      await writeSql(ui, "delete from public.orders")
      await runCommand(ui, "explain analyze")
      assert.match(lastMessage(ui) ?? "", /:explain analyze would run this write/)
      assert.match(statusLine(ui), /This profile is read-only/)
      await ui.press("escape")

      // A transaction does not help, and can be left.
      await writeSql(ui, "begin;\ndelete from public.orders;\ncommit;")
      await runCommand(ui, "run")
      assert.equal(state.run.failure?.message, `Statement 2 of 3: ${cannot("DELETE")}`)
      await writeSql(ui, "rollback")
      await ui.press("enter")
      assert.equal(state.run.failure, null)

      // The connection still reads, and nothing at all was written.
      await writeSql(ui, "select count(*) as orders_left from public.orders")
      await ui.press("enter")
      assert.match(ui.screen(), / ◻ +20000 /)
      const saved = join(project.directory, "count.csv")
      await runCommand(ui, `export csv ${saved}`)
      assert.equal(readFileSync(saved, "utf8").trimEnd(), "orders_left\n20000")
      assert.deepEqual(contentOf(db), seed)
    })
  })
}
