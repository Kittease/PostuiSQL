// A profile that is read-only: everything can be read, and every way to write is refused.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { describe, test } from "node:test"
import type { TestInterface } from "../helpers/interface.ts"
import {
  contentOf,
  createShop,
  keepAfter,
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

/** The keys of the grid that change rows, each as it is typed. */
const editingKeys: readonly (readonly string[])[] = [
  ["i"],
  ["enter"],
  ["E"],
  ["o"],
  ["p"],
  ["d", "d"],
  // The last key leaves the selection.
  ["V", "j", "d", "d", "escape"],
]

/** The same, from the actions that say they edit: one that is added later is tried too. */
function registeredKeys({ app }: TestInterface): readonly (readonly string[])[] {
  const editing = app.keymap.actions().filter(({ edits }) => edits === true)
  return app.keymap
    .bindings()
    .filter(
      ({ action, context, modes }) =>
        context === "component:grid" &&
        modes.includes("normal") &&
        editing.some(({ id }) => id === action),
    )
    .map(({ chords }) => chords)
}

const lastMessage = (ui: TestInterface) => ui.app.state.notifications.at(0)?.message

/** Checks that the whole message can be read, in the status line or on the rows above it. */
function expectReadable(ui: TestInterface): void {
  const message = lastMessage(ui) ?? assert.fail("There is no message.")
  assert.ok(ui.screen().replace(/\s+/g, " ").includes(message), ui.screen())
}

/** Checks that what was just pressed was refused because of the profile, then forgets the message. */
async function expectRefused(ui: TestInterface, what: string): Promise<void> {
  const { state } = ui.app
  assert.equal(
    lastMessage(ui),
    "This profile is read-only. Connect with another one to edit.",
    what,
  )
  expectReadable(ui)
  assert.deepEqual(
    [state.cellEditor, state.valueEditor, state.review, state.dialogs],
    [null, null, null, []],
    what,
  )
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

      await keepAfter(ui, "1000")
      assert.match(mainText(ui), /WHERE status = 'paid' 2 AND id > 1000 3 ORDER BY total;/)
      assert.match(ui.screen(), / ◻ +\d+ +\d+ → +paid /)

      // Foreign keys are followed, both ways.
      await ui.press("h", "h", "g", "d")
      assert.match(statusLine(ui), /shop › public\.customers/)
      await ui.press("g", "r")
      assert.match(ui.screen(), /orders · customer_id · 10 rows/)
      await ui.press("enter")
      assert.match(mainText(ui), /SELECT \* FROM public\.orders 1 WHERE customer_id = \d+;/)
      await ui.press("ctrl+o", "ctrl+o")
      assert.match(mainText(ui), /WHERE status = 'paid' 2 AND id > 1000 3 ORDER BY total;/)

      // A value is read whole, and a row is copied, which gives `p` something to paste.
      await ui.press("l", "K")
      assert.match(ui.screen(), /─ status ─+╮[^╰]*│ paid +│/)
      await ui.press("escape", "y", "y")
      assert.match(ui.clipboard.text, /^id\t.*\n\d+\t\d+\tpaid\t/)
      await ui.press("escape")

      // The keys, the clicks and the commands that change rows.
      const registered = registeredKeys(ui)
      assert.ok(registered.length > 0)
      for (const keys of [...editingKeys, ...registered]) {
        await ui.press(...keys)
        await expectRefused(ui, keys.join(" "))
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
      // The other keys of the queue find nothing in it.
      for (const [key, nothing] of [
        ["x", undefined],
        ["D", "There is nothing to discard."],
        ["u", "There is nothing to undo."],
        ["ctrl+r", "There is nothing to redo."],
      ] as const) {
        await ui.press(key)
        assert.equal(lastMessage(ui), nothing, key)
        assert.deepEqual([state.queue.changes, state.dialogs], [[], []], key)
        await ui.press("escape")
      }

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
      assert.match(lastMessage(ui) ?? "", /This profile is read-only/)
      expectReadable(ui)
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
      await runCommand(ui, "explain")
      assert.match(mainText(ui), /Aggregate/)
      const saved = join(project.directory, "count.csv")
      await runCommand(ui, `export csv ${saved}`)
      assert.equal(readFileSync(saved, "utf8").trimEnd(), "orders_left\n20000")

      // Snippets are files of the user, not data: they are saved, and opened with their chart.
      await runCommand(ui, "saveas count")
      await ui.press("enter")
      const snippet = join(dirname(project.profiles), "queries", "count.sql")
      assert.match(readFileSync(snippet, "utf8"), /^select count\(\*\) as orders_left /)
      await ui.press("g", "4", "/")
      ui.terminal.type("revenue")
      await ui.press("enter", "enter")
      assert.match(mainText(ui), /█.* bar · 12 rows/)
      assert.deepEqual(contentOf(db), seed)
    })
  })
}
