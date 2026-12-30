import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { computedField, createFakeServices } from "../../core/fakes/index.ts"
import { PgError } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { openSample } from "../demo.ts"
import type { Position } from "../editor/buffer.ts"
import { at } from "../editor/testing.ts"
import { openTable } from "../open-table.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/run/run.test.ts
const asText = { serializers: [(value: string) => value] }

const sizes = [
  [80, 24],
  [160, 50],
] as const

interface Options {
  readonly cursor?: Position
  readonly columns?: number
  readonly rows?: number
  /** Which profile of the sample to connect to, or null for none. */
  readonly profile?: number | null
}

/** The app on the SQL panel, which holds `sql`, connected to a sample profile. */
async function openEditor(sql: string, options: Options = {}): Promise<UiTest> {
  const { cursor = at(0, 0), columns = 80, rows = 24, profile = 0 } = options
  const services = createFakeServices()
  for (const table of ["orders", "customers"]) {
    services.shop.respond(`delete from ${table}`, { command: "DELETE 7" })
  }
  services.shop.respond("insert into orders default values", { command: "INSERT 0 1" })
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  if (profile !== null) {
    ui.press("g", "g", ...Array<string>(profile).fill("j"), "enter")
    await ui.settle()
  }
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
    state.editor.vim.moveTo(cursor)
  })
  return ui
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** Presses keys that start something a fake holds back, and lets it reach the fake. */
async function wait(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
}

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  await press(ui, "enter")
}

const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
/** What was sent, each text once: the fake sends a query again for each window of its rows. */
const sent = (ui: UiTest) => [...new Set(ui.services.connections.current?.statements)]
const cursorOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.cursor
const commands = (ui: UiTest) => ui.app.state.run.results.map(({ command }) => command)
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─\s]+/g, " ")
const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""

const three = "select id from orders;\n\nselect name\nfrom customers;\nselect 1;"

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("the results, a question, an error and what is running", async (t) => {
      const ui = await openEditor("delete from orders;\nselect * from ordrs;", { columns, rows })
      await press(ui, "enter")
      t.assert.snapshot(ui.screen(), asText)
      await press(ui, "y")
      t.assert.snapshot(ui.screen(), asText)
      await press(ui, "j", "enter")
      t.assert.snapshot(ui.screen(), asText)
      ui.services.connections.current?.pause()
      await wait(ui, "enter")
      ui.advance(65_000)
      assert.match(hints(ui), /Running the statement 1 min 05 s · Ctrl\+c cancel$/)
      await press(ui, "ctrl+c")
    })
  })
}

describe("what runs", () => {
  test("Enter runs the statement under the cursor, and keeps what it gave", async () => {
    const ui = await openEditor(three, { cursor: at(3, 2) })
    await press(ui, "enter")
    assert.deepEqual(sent(ui), ["select name\nfrom customers"])
    const [result] = ui.app.state.run.results
    assert.equal(result?.sql, "select name\nfrom customers")
    assert.deepEqual(
      result?.fields.map(({ name }) => name),
      ["name"],
    )
    const window = await result?.source?.fetch(0, 1)
    assert.equal(window?.rows.length, 1)
    assert.equal(ui.app.state.run.failure, null)
    assert.deepEqual(messages(ui), ["SELECT in 0 ms"])
  })

  test("with a selection, Enter runs what is selected and goes back to normal mode", async () => {
    const ui = await openEditor(three, { cursor: at(2, 0) })
    await press(ui, "V", "G", "enter")
    assert.deepEqual(sent(ui), ["select name\nfrom customers", "select 1"])
    assert.equal(ui.app.state.mode, "normal")
    assert.equal(ui.app.state.editor.vim.buffer.selection, undefined)
  })

  test("a selection inside a statement is run as it is", async () => {
    const ui = await openEditor("select 1 + 1", { cursor: at(0, 0) })
    await press(ui, "v", "f", "1", "enter")
    assert.deepEqual(sent(ui), ["select 1"])
  })

  test(":run runs the whole text from any panel", async () => {
    const ui = await openEditor(three)
    ui.update((state) => focusPanel(state, "schema"))
    await command(ui, "run")
    assert.equal(sent(ui).length, 3)
    assert.deepEqual(messages(ui), ["3 statements in 0 ms. The last one: SELECT"])
    // Only the last one still has rows to read.
    assert.deepEqual(
      ui.app.state.run.results.map(({ source }) => source !== null),
      [false, false, true],
    )
    // They are in the grid.
    assert.match(ui.screen(), /◻ +\?column\?/)
    assert.match(ui.screen(), /◻ +1 /)
  })

  test("opening a table replaces what the last run gave", async () => {
    const ui = await openEditor("select 1")
    await press(ui, "enter")
    assert.equal(ui.app.state.run.results.length, 1)
    ui.app.run(() => openTable(ui.app, { schema: "public", name: "orders" }))
    await press(ui, "tab", "enter")
    assert.match(ui.app.state.editor.vim.buffer.text, /orders/)
    assert.deepEqual(
      ui.app.state.run.results.map(({ sql }) => sql),
      ["SELECT * FROM public.orders"],
    )
  })

  test("reads as many rows at once as the settings say", async () => {
    const ui = await openEditor("select 1")
    await command(ui, "set grid.window_size 50")
    ui.update((state) => focusPanel(state, "sql"))
    const sizesAsked: (number | undefined)[] = []
    const { data } = ui.services
    const open = data.open.bind(data)
    data.open = (connection, sql, params, options) => {
      sizesAsked.push((options as { windowSize?: number } | undefined)?.windowSize)
      return open(connection, sql, params, options)
    }
    await press(ui, "enter")
    assert.deepEqual(sizesAsked, [50])
  })

  test("a statement without rows gives its command tag", async () => {
    const ui = await openEditor("insert into orders default values")
    await press(ui, "enter")
    assert.deepEqual(commands(ui), ["INSERT 0 1"])
    assert.equal(ui.app.state.run.results.at(0)?.source, null)
    assert.match(ui.screen(), /INSERT 0 1 · 0 ms/)
  })

  test("notices are kept and shown", async () => {
    const ui = await openEditor("do 'x'")
    const notice = { severity: "NOTICE", code: "00000", message: "hello", detail: null, hint: null }
    ui.services.shop.respond("do 'x'", { command: "DO", notices: [notice] })
    await press(ui, "enter")
    assert.deepEqual(ui.app.state.run.results.at(0)?.notices, [notice])
    assert.match(ui.screen(), /NOTICE: hello/)
  })

  test("the rows of another statement leave the screen, but not when the new one fails", async () => {
    const ui = openUiTest()
    await ui.settle()
    ui.app.run(() => openSample(ui.app))
    await ui.settle()
    ui.update((state) => {
      openObject(state, { kind: "query", title: "scratch" }, "select nope from orders;\nselect 1;")
      focusPanel(state, "sql")
    })
    await press(ui, "enter")
    assert.notEqual(ui.app.state.run.failure, null)
    assert.notEqual(ui.app.state.grid, null)
    await press(ui, "j", "enter")
    assert.deepEqual(
      ui.app.state.grid?.columns.map(({ name }) => name),
      ["?column?"],
    )
    assert.deepEqual(ui.app.state.sources, [])
  })

  test("a run closes the rows of the one before", async () => {
    const ui = await openEditor(three)
    await press(ui, "enter")
    const source = ui.app.state.run.results.at(0)?.source
    await press(ui, "enter")
    await assert.rejects(async () => source?.fetch(0, 1), /This result is closed/)
  })
})

describe("what does not run", () => {
  for (const [name, sql, options, expected] of [
    ["without a connection", "select 1", { profile: null }, /Not connected\. Press Enter on a/],
    ["an empty text", " -- nothing\n", {}, /There is no statement to run\./],
    [
      "a numbered parameter",
      "select $2, :id",
      {},
      /\$2 cannot be given a value\. Write it as :name/,
    ],
  ] as const) {
    test(`${name} is explained`, async () => {
      const ui = await openEditor(sql, options)
      await press(ui, "enter")
      assert.match(messages(ui).join(), expected)
      assert.deepEqual(sent(ui), [])
      assert.equal(ui.app.state.run.running, false)
    })
  }

  test("f then Enter only gives up the find", async () => {
    const ui = await openEditor("select 1")
    await press(ui, "f", "enter")
    assert.deepEqual(sent(ui), [])
  })

  test("a second statement while one runs", async () => {
    const ui = await openEditor("select 1")
    ui.services.connections.current?.pause()
    await wait(ui, "enter")
    await wait(ui, "enter")
    assert.match(messages(ui).join(), /A statement is still running\./)
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.deepEqual(sent(ui), ["select 1"])
  })
})

describe("the confirmation", () => {
  test("DELETE without WHERE asks, and does nothing when declined", async () => {
    for (const keys of [["enter"], ["n"], ["escape"]]) {
      const ui = await openEditor("DELETE FROM orders")
      await press(ui, "enter")
      assert.match(prose(ui), /Run on shop-local\? .*DELETE FROM orders It has no WHERE/)
      await press(ui, ...keys)
      assert.deepEqual(sent(ui), [], keys.join())
      assert.deepEqual(ui.app.state.run.results, [])
      assert.equal(ui.app.state.run.running, false)
      assert.deepEqual(messages(ui), [])
    }
  })

  test("y runs it", async () => {
    const ui = await openEditor("DELETE FROM orders")
    await press(ui, "enter")
    await press(ui, "y")
    assert.deepEqual(commands(ui), ["DELETE 7"])
  })

  test("several statements are asked about once, before the first one runs", async () => {
    const ui = await openEditor("select 1; delete from orders; delete from customers;")
    await command(ui, "run")
    assert.deepEqual(sent(ui), [])
    assert.match(prose(ui), /delete from orders .* delete from customers /)
    await press(ui, "y")
    assert.deepEqual(commands(ui), ["SELECT", "DELETE 7", "DELETE 7"])
  })

  test("a read-only profile does not ask: the server refuses", async () => {
    const ui = await openEditor("delete from orders", { profile: 2 })
    assert.equal(ui.app.state.profile?.readOnly, true)
    await press(ui, "enter")
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.deepEqual(messages(ui), [
      "This profile is read-only: cannot execute DELETE in a read-only transaction.",
    ])
  })
})

describe("an error", () => {
  test("shows the message, and the cursor goes to the position", async () => {
    // The emoji is one character for the server, and two for a string.
    const ui = await openEditor("select 1;\n/* 🎉 */ select '🎉',\n  nope from orders", {
      cursor: at(1, 9),
    })
    const error = { severity: "ERROR", code: "42703", message: 'column "nope" does not exist' }
    const hint = "Try another"
    ui.services.shop.failOn("nope", new PgError({ ...error, position: 15, hint }))
    await press(ui, "enter")
    assert.deepEqual(cursorOf(ui), at(2, 2))
    assert.deepEqual(messages(ui), ['column "nope" does not exist'])
    assert.match(ui.screen(), /Hint: Try another/)
  })

  test("in a selection counts from where the selection starts", async () => {
    const ui = await openEditor("select 1;\nselect 2;\nselct 3;", { cursor: at(1, 0) })
    await press(ui, "V", "j", "enter")
    assert.deepEqual(cursorOf(ui), at(2, 0))
    assert.match(messages(ui).join(), /^Statement 2 of 2: syntax error at or near "selct"$/)
  })

  test("stops the ones after it, and keeps what the ones before gave", async () => {
    const ui = await openEditor("select 1;\nselct 2;\nselect 3;")
    await command(ui, "run")
    assert.deepEqual(sent(ui), ["select 1", "selct 2"])
    assert.deepEqual(commands(ui), ["SELECT"])
    assert.notEqual(ui.app.state.run.results.at(0)?.source, null)
    assert.equal(ui.app.state.run.failure?.number, 2)
    assert.deepEqual(cursorOf(ui), at(1, 0))
  })

  test("leaves the cursor alone once the user has changed the text", async () => {
    const ui = await openEditor("select 1;\nselct 2;", { cursor: at(1, 3) })
    ui.services.connections.current?.pause()
    await wait(ui, "enter")
    ui.press("g", "g", "x")
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.deepEqual(cursorOf(ui), at(0, 0))
    assert.match(messages(ui).join(), /syntax error/)
  })

  test("leaves the status line when the statement runs again", async () => {
    const ui = await openEditor("selct 1;")
    await press(ui, "enter")
    await press(ui, "enter")
    assert.equal(messages(ui).length, 1)
    ui.update((state) => state.editor.vim.replaceText("select 1;"))
    await press(ui, "enter")
    assert.deepEqual(messages(ui), ["SELECT in 0 ms"])
    assert.equal(ui.app.state.run.failure, null)
  })
})

describe("Ctrl+c", () => {
  test("cancels the statement, and leaves what was there before", async () => {
    const ui = await openEditor("select 1")
    await press(ui, "enter")
    assert.deepEqual(messages(ui), ["SELECT in 0 ms"])
    ui.services.connections.current?.pause()
    await wait(ui, "enter")
    await press(ui, "ctrl+c")
    assert.deepEqual(messages(ui), ["Cancelled."])
    assert.deepEqual(ui.app.state.busy, [])
    assert.equal(ui.app.state.run.running, false)
    assert.deepEqual(commands(ui), ["SELECT"])
  })

  test("stops the statements that follow too", async () => {
    const ui = await openEditor("select 1; select 2; select 3;")
    ui.services.connections.current?.pause()
    ui.press(":")
    ui.terminal.type("run")
    await wait(ui, "enter")
    assert.match(hints(ui), /Running statement 1 of 3/)
    await press(ui, "ctrl+c")
    assert.deepEqual(messages(ui), ["Cancelled at statement 1 of 3."])
    assert.deepEqual(sent(ui), ["select 1"])
  })

  test("a time limit of the server is an error, not a cancellation", async () => {
    const ui = await openEditor("select 1")
    const message = "canceling statement due to statement timeout"
    ui.services.connections.current?.failNext(
      new PgError({ severity: "ERROR", code: "57014", message }),
    )
    await press(ui, "enter")
    assert.deepEqual(messages(ui), [message])
  })
})

test("a transaction stays open between two runs, and the Results tab says so", async () => {
  const ui = await openEditor("begin;\nselect 1;\ncommit;")
  await press(ui, "enter")
  assert.match(prose(ui), /A transaction is open\. COMMIT keeps its changes/)
  await press(ui, "j", "enter", "j")
  assert.equal(ui.app.state.session.connection?.transactionState, "in-transaction")
  await press(ui, "enter")
  assert.deepEqual(commands(ui), ["COMMIT"])
  assert.doesNotMatch(ui.screen(), /A transaction is open/)
})

test("what a new session lost is told once", async () => {
  const ui = await openEditor("select 1")
  const connection = ui.services.connections.current
  connection?.pause()
  await wait(ui, "enter")
  connection?.warnings.push("The connection was opened again.")
  connection?.resume()
  await ui.settle()
  assert.ok(messages(ui).includes("The connection was opened again."))
})

test("a result with rows and a tag, as RETURNING gives, keeps both", async () => {
  const sql = "insert into orders default values returning id"
  const ui = await openEditor(sql)
  const answer = { fields: [computedField("id", 20)], rows: [["7"]], command: "INSERT 0 1" }
  ui.services.shop.respond(sql, answer)
  await press(ui, "enter")
  const [result] = ui.app.state.run.results
  assert.equal(result?.command, "INSERT 0 1")
  assert.deepEqual((await result?.source?.fetch(0, 10))?.rows, [["7"]])
})
