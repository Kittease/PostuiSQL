import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { parseSnippet } from "../../config/snippets.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import type { DataSource } from "../../core/index.ts"
import { focusPanel, openObject, showTab } from "../actions.ts"
import { openSample } from "../demo.ts"
import { at } from "../editor/testing.ts"
import { countDelayMs } from "../grid/rows.ts"
import { openTable as openRows } from "../open-table.ts"
import type { AppState } from "../state.ts"
import { bufferTitles } from "./titles.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/buffers/buffers.test.ts
const asText = { serializers: [(value: string) => value] }

const sizes = [
  [80, 24],
  [160, 50],
] as const

const customers = { schema: "public", name: "customers" }
const pending = { kind: "snippet", scope: "repo", name: "pending-orders" } as const

function openTable(state: AppState, name: string, schema = "public"): void {
  openObject(state, { kind: "table", relation: { schema, name } })
}

function openQuery(state: AppState, sql: string): void {
  openObject(state, { kind: "query", title: "scratch" }, sql)
}

/** The app with `public.orders` in the grid, which has the focus. */
async function openOrders(columns = 80, rows = 24): Promise<UiTest> {
  const ui = openUiTest({ columns, rows })
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  return ui
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  await press(ui, "enter")
}

/** Lets what a paused fake holds back reach it. */
async function wait(ui: UiTest): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
}

const titles = (ui: UiTest) => bufferTitles(ui.app.state)
const textOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─\s]+/g, " ")
const runOf = (ui: UiTest) => ui.app.state.run
const failure = (ui: UiTest) => runOf(ui).failure?.message ?? ""
/** The row and the column of the cursor of the grid. */
const cell = ({ app }: UiTest) => [app.state.grid?.row, app.state.grid?.column]
const strip = (ui: UiTest) => ui.terminal.screen().find((line) => line.includes("─ 5 ")) ?? ""

/** The title of the active buffer. */
function shown(ui: UiTest): string | undefined {
  const { list, active } = ui.app.state.buffers
  return titles(ui)[list.findIndex(({ id }) => id === active)]
}

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("the strip and the list of the buffers", async (t) => {
      const ui = await openOrders(columns, rows)
      assert.match(strip(ui), /─ 5 SQL · orders ─/)
      ui.update((state) => {
        openTable(state, "customers")
        openQuery(state, "select 1;\nselect 2;")
        focusPanel(state, "sql")
      })
      ui.press("x")
      assert.match(strip(ui), /─ 5 SQL {2}orders {2}customers {2}scratch \[\+\] ─/)
      t.assert.snapshot(ui.screen(), asText)
      await command(ui, "ls")
      t.assert.snapshot(ui.screen(), asText)
    })

    test("a strip that is too long keeps the active buffer in view", () => {
      const ui = openUiTest({ columns, rows })
      const names = Array.from({ length: 12 }, (_, index) => `a_table_with_a_long_name_${index}`)
      ui.update((state) => {
        for (const name of names) {
          openTable(state, name)
        }
      })
      assert.match(strip(ui), /─ 5 SQL {2}… .*a_table_with_a_long_nam…/)
      assert.match(strip(ui), /[─╮]$/)
      ui.press("g", "t")
      assert.match(strip(ui), /─ 5 SQL {2}a_table_with_a_long_nam…/)
      assert.match(strip(ui), /… ─*╮$/)
    })

    test("each buffer keeps its text, its cursor, its rows and its tab", async () => {
      const ui = await openOrders(columns, rows)
      const { state } = ui.app
      ui.press("4", "0", "j", "3", "l")
      const before = ui.screen()
      const { grid } = state
      ui.update((other) => {
        openQuery(other, "select 1;\nselect 2;")
        other.editor.vim.moveTo(at(1, 4))
        showTab(other, "chart")
      })
      assert.equal(state.grid, null)
      assert.match(ui.screen(), /This query has no chart/)
      ui.press("g", "t")
      assert.equal(state.grid, grid)
      assert.deepEqual(cell(ui), [40, 3])
      assert.equal(state.tab, "results")
      assert.equal(textOf(ui), "SELECT * FROM public.orders;")
      // Everything is where it was, below the strip.
      const below = (screen: string) =>
        screen
          .split("\n")
          .filter((line) => !line.includes("─ 5 SQL"))
          .slice(0, -1)
      assert.deepEqual(below(ui.screen()), below(before))
      ui.press("g", "T")
      assert.equal(textOf(ui), "select 1;\nselect 2;")
      assert.deepEqual(state.editor.vim.buffer.cursor, at(1, 4))
      assert.equal(state.tab, "chart")
    })
  })
}

describe("opening", () => {
  test("the first thing takes the place of the empty buffer", () => {
    const ui = openUiTest()
    ui.update((state) => openTable(state, "orders"))
    assert.deepEqual(titles(ui), ["orders"])
  })

  test("a table or a snippet that is open is shown as it was left", () => {
    const ui = openUiTest()
    ui.update((state) => {
      assert.equal(openObject(state, { kind: "table", relation: customers }), true)
      state.editor.vim.replaceText("select 1")
      assert.equal(openObject(state, pending, "select 2"), true)
      assert.equal(openObject(state, { kind: "table", relation: { ...customers } }), false)
    })
    assert.equal(textOf(ui), "select 1")
    ui.update((state) => assert.equal(openObject(state, pending, "select 3"), false))
    assert.equal(textOf(ui), "select 2")
    assert.deepEqual(titles(ui), ["customers [+]", "pending-orders"])
    // The same names, but other things.
    ui.update((state) => {
      openObject(state, { kind: "snippet", scope: "user", name: "pending-orders" }, "")
      openTable(state, "customers", "audit")
    })
    assert.deepEqual(titles(ui), [
      "public.customers [+]",
      "pending-orders",
      "pending-orders",
      "audit.customers",
    ])
  })

  test("a name with a line break stays on one line", async () => {
    const ui = openUiTest()
    ui.update((state) => {
      openTable(state, "two\nlines")
      openTable(state, "customers")
    })
    assert.match(strip(ui), /─ 5 SQL {2}two\\nlines {2}customers ─/)
    await command(ui, "ls")
    assert.match(ui.screen(), /public\.two\\nlines · SELECT/)
  })

  test("what is open already is not left, nor added to the jumps", () => {
    const ui = openUiTest()
    ui.update((state) => {
      openTable(state, "orders")
      openTable(state, "customers")
      openTable(state, "customers")
    })
    assert.deepEqual(ui.app.state.buffers.back, [{ buffer: 1, rows: null }])
  })

  test(":new opens a scratch query each time, with the focus on it", async () => {
    const ui = await openOrders()
    await command(ui, "new")
    await press(ui, "i", "1", "escape")
    await command(ui, "new")
    assert.deepEqual(titles(ui), ["orders", "scratch [+]", "scratch 2"])
    assert.equal(ui.app.state.focus, "sql")
    assert.equal(textOf(ui), "")
  })

  test("the editor goes back to normal mode, and a search in the rows ends", async () => {
    const ui = await openOrders()
    ui.press("/", "4")
    ui.update((state) => openTable(state, "customers"))
    assert.equal(ui.app.state.searching, null)
    ui.press("g", "5", "i", "a")
    ui.update((state) => openTable(state, "orders"))
    assert.equal(ui.app.state.mode, "normal")
    ui.press("g", "t", "x")
    assert.equal(textOf(ui), "SELECT * FROM public.customers;")
  })
})

describe("going from one to another", () => {
  function openThree(): UiTest {
    const ui = openUiTest()
    ui.update((state) => {
      for (const name of ["orders", "customers", "products"]) {
        openTable(state, name)
      }
    })
    return ui
  }

  test("gt and gT go around the strip, from any panel, and gt goes to a position", () => {
    const ui = openThree()
    const seen: (string | undefined)[] = []
    for (const keys of ["g t", "g t", "g T", "g T", "2 g T", "3 g t", "2 g t", "g 5 g t"]) {
      ui.press(...keys.split(" "))
      seen.push(shown(ui))
    }
    assert.deepEqual(seen, [
      "orders",
      "customers",
      "orders",
      "products",
      "orders",
      "products",
      "customers",
      "products",
    ])
    ui.press("9", "g", "t")
    assert.equal(shown(ui), "products")
    assert.deepEqual(messages(ui), ["There is no buffer 9. Type :ls to see them."])
  })

  test("with one buffer, the keys say that there is no other", () => {
    const ui = openUiTest()
    ui.press("g", "t", "ctrl+o", "ctrl+i")
    assert.deepEqual(messages(ui), [
      "No other buffer is open. Type :new to open one.",
      "There is no earlier buffer to go back to.",
      "There is no later buffer to go forward to.",
    ])
  })

  test("Ctrl+o goes back, Ctrl+i and gi go forward", () => {
    const ui = openThree()
    const seen: (string | undefined)[] = []
    for (const keys of ["ctrl+o", "ctrl+o", "ctrl+i", "g i", "2 ctrl+o", "9 g i", "g 5 ctrl+o"]) {
      ui.press(...keys.split(" "))
      seen.push(shown(ui))
    }
    assert.deepEqual(seen, [
      "customers",
      "orders",
      "customers",
      "products",
      "orders",
      "products",
      "customers",
    ])
    // Going elsewhere forgets the way forward.
    ui.press("1", "g", "t")
    ui.press("ctrl+i")
    assert.equal(shown(ui), "orders")
    ui.press("ctrl+o")
    assert.equal(shown(ui), "customers")
  })

  test("in a terminal without the protocol of kitty, Ctrl+i is Tab and gi still works", () => {
    const ui = openThree()
    ui.press("ctrl+o")
    const { focus } = ui.app.state
    ui.terminal.input("\t")
    assert.notEqual(ui.app.state.focus, focus)
    assert.equal(shown(ui), "customers")
    ui.press("g", "i")
    assert.equal(shown(ui), "products")
  })

  test(":ls starts on the active buffer and shows the one that is picked", async () => {
    const ui = openThree()
    await command(ui, "ls")
    assert.match(prose(ui), /public\.orders · SELECT \* FROM public\.orders;/)
    await press(ui, "k", "enter")
    assert.equal(shown(ui), "customers")
    await command(ui, "ls")
    await press(ui, "j", "escape")
    assert.equal(shown(ui), "customers")
  })
})

describe(":bd", () => {
  test("shows the buffer before it, and closes the rows", async () => {
    const ui = await openOrders()
    ui.update((state) => {
      openTable(state, "customers")
      openTable(state, "products")
    })
    ui.press("1", "g", "t")
    const { grid } = ui.app.state
    assert.ok(grid)
    let closed = 0
    grid.close = () => {
      closed++
    }
    await command(ui, "bd")
    assert.equal(closed, 1)
    assert.equal(shown(ui), "products")
    assert.deepEqual(titles(ui), ["customers", "products"])
    // The one that was closed is not on the way back.
    ui.press("ctrl+o")
    assert.equal(shown(ui), "customers")
    ui.press("ctrl+o")
    assert.equal(shown(ui), "customers")
  })

  test("leaves an empty buffer after the last one", async () => {
    const ui = await openOrders()
    await command(ui, "bd")
    const { state } = ui.app
    assert.deepEqual([state.open, state.grid, textOf(ui)], [null, null, ""])
    assert.deepEqual(state.buffers.back, [])
    assert.match(strip(ui), /─ 5 SQL ─/)
    ui.update((other) => openTable(other, "customers"))
    assert.deepEqual(titles(ui), ["customers"])
  })

  test("asks before what was typed in a query is lost", async () => {
    const ui = openUiTest()
    await ui.settle()
    await command(ui, "new")
    ui.press("i", "1", "escape")
    await command(ui, "bd")
    assert.match(prose(ui), /Close scratch .*What you typed in the SQL panel will be lost/)
    await press(ui, "enter")
    assert.equal(textOf(ui), "1")
    await command(ui, "bd")
    await press(ui, "y")
    assert.equal(textOf(ui), "")
    assert.equal(ui.app.state.open, null)
  })

  test("does not ask when only the filters of a table changed", async () => {
    const ui = await openOrders()
    ui.update((state) => focusPanel(state, "results"))
    ui.press("s")
    await ui.settle()
    assert.match(textOf(ui), /ORDER BY/)
    await command(ui, "bd")
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.equal(textOf(ui), "")
  })

  /** A snippet with a line deleted from its text. */
  async function openModified(): Promise<UiTest> {
    const services = createFakeServices()
    const text = "-- @title Pending\nselect 1;\nselect 2;"
    services.config.snippets.items = [parseSnippet(pending, text)]
    const ui = openUiTest({ services })
    await ui.settle()
    ui.update((state) => {
      openObject(state, pending, text)
      focusPanel(state, "sql")
    })
    ui.press("G", "d", "d")
    await command(ui, "bd")
    return ui
  }

  const saved = (ui: UiTest) =>
    ui.services.config.snippets.items.find(({ name }) => name === "pending-orders")

  test("a modified snippet is saved, then closed", async () => {
    const ui = await openModified()
    assert.match(prose(ui), /Close pending-orders .*Save them and close/)
    await press(ui, "enter")
    assert.equal(saved(ui)?.text, "-- @title Pending\nselect 1;\n")
    assert.equal(saved(ui)?.title, "Pending")
    assert.equal(ui.app.state.open, null)
  })

  test("a modified snippet is closed without being saved, or stays", async () => {
    const ui = await openModified()
    const before = saved(ui)
    for (const keys of [["escape"], ["G", "enter"]]) {
      await press(ui, ...keys)
      assert.equal(ui.app.state.open?.kind, "snippet")
      await command(ui, "bd")
    }
    await press(ui, "j", "enter")
    assert.equal(ui.app.state.open, null)
    assert.equal(saved(ui), before)
  })

  test("a snippet that cannot be saved stays, with the reason", async () => {
    const ui = await openModified()
    ui.services.config.snippets.failNext(new Error("The disk is full."))
    await press(ui, "enter")
    assert.deepEqual(messages(ui), ["The disk is full."])
    assert.deepEqual(titles(ui), ["pending-orders [+]"])
  })

  test("a snippet that was not modified is closed at once", async () => {
    const ui = openUiTest()
    ui.update((state) => openObject(state, pending, "select 1"))
    await command(ui, "bd")
    assert.equal(ui.app.state.open, null)
  })
})

describe("running", () => {
  async function connect(sql: string): Promise<UiTest> {
    const services = createFakeServices()
    const ui = openUiTest({ services })
    await ui.settle()
    await press(ui, "enter")
    ui.update((state) => {
      openQuery(state, sql)
      focusPanel(state, "sql")
    })
    return ui
  }

  /** Counts how many times the rows of a result are closed. */
  function countCloses(source: DataSource | null | undefined): () => number {
    assert.ok(source)
    let closes = 0
    const close = source.close.bind(source)
    source.close = () => {
      closes++
      return close()
    }
    return () => closes
  }

  test("each buffer has its own results", async () => {
    const ui = await connect("select id from orders")
    await press(ui, "enter")
    const { results } = ui.app.state.run
    ui.update((state) => openQuery(state, "select name from ordrs"))
    assert.deepEqual(runOf(ui).results, [])
    await press(ui, "enter")
    assert.match(failure(ui), /ordrs/)
    ui.press("g", "t")
    assert.equal(runOf(ui).results, results)
    assert.equal(failure(ui), "")
    ui.press("g", "t")
    assert.match(failure(ui), /ordrs/)
  })

  test("the results go to the buffer that ran, even when another one is shown", async () => {
    const ui = await connect("select id from orders")
    await press(ui, "enter")
    const closes = countCloses(runOf(ui).results.at(-1)?.source)
    ui.services.connections.current?.pause()
    ui.press("enter")
    await wait(ui)
    ui.update((state) => openTable(state, "customers"))
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.deepEqual(runOf(ui).results, [])
    assert.ok(closes() > 0)
    ui.press("ctrl+o")
    assert.equal(runOf(ui).results.length, 1)
    assert.notEqual(runOf(ui).results.at(-1)?.source, null)
  })

  test("an error moves the cursor of the buffer that ran, not of the one on the screen", async () => {
    const ui = await connect("select 1;\nselect id from ordrs")
    ui.press("j")
    ui.services.connections.current?.pause()
    ui.press("enter")
    await wait(ui)
    ui.update((state) => openTable(state, "customers"))
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.equal(failure(ui), "")
    assert.deepEqual(ui.app.state.editor.vim.buffer.cursor, at(0, 0))
    ui.press("ctrl+o")
    assert.match(failure(ui), /ordrs/)
    assert.deepEqual(ui.app.state.editor.vim.buffer.cursor, at(1, 15))
  })

  const orders = { schema: "public", name: "orders" }
  const events = { schema: "audit", name: "events" }
  const columnNames = (ui: UiTest) => ui.app.state.grid?.columns.map(({ name }) => name)
  const sourceNames = (ui: UiTest) => ui.app.state.sources.map(({ relation }) => relation.name)
  const sent = (ui: UiTest) => ui.services.connections.current?.statements ?? []

  /** Shows the rows of a table, as Enter in the Schema panel does. */
  async function open(ui: UiTest, relation: typeof orders): Promise<void> {
    ui.update(() => openRows(ui.app, relation))
    await ui.settle()
  }

  for (const [columns, rows] of sizes) {
    test(`each buffer has its own rows and its own count, at ${columns}x${rows}`, async () => {
      const ui = await connect("select name from customers")
      ui.terminal.resize(columns, rows)
      await press(ui, "enter")
      await open(ui, events)
      await press(ui, "2", "j")
      await open(ui, orders)
      await press(ui, "4", "0", "j")
      const position = (text: string) => assert.ok(ui.screen().includes(` ${text} · `), ui.screen())
      position("row 41 of 64")
      assert.deepEqual(sourceNames(ui), ["orders"])
      // Only an estimate for now: its rows were never left alone.
      ui.press("ctrl+o")
      await ui.settle()
      position("row 3 of ~48000000")
      assert.deepEqual(sourceNames(ui), ["events"])
      ui.advance(countDelayMs)
      await ui.settle()
      position("row 3 of 5000")
      ui.press("ctrl+o")
      await ui.settle()
      assert.deepEqual(columnNames(ui), ["name"])
      assert.deepEqual(sourceNames(ui), [])
      const before = sent(ui).length
      ui.press("ctrl+i")
      await ui.settle()
      position("row 3 of 5000")
      ui.press("ctrl+i")
      await ui.settle()
      position("row 41 of 64")
      // Opening it shows the rows that are there.
      await open(ui, events)
      position("row 3 of 5000")
      assert.equal(sent(ui).length, before)
    })
  }

  test("the rows of a buffer that is left are no longer counted", async () => {
    const ui = await connect("select 1")
    await open(ui, events)
    ui.services.connections.current?.pause()
    ui.press("G")
    await wait(ui)
    const { grid } = ui.app.state
    assert.equal(grid?.isCounting, true)
    ui.press("ctrl+o")
    assert.equal(grid?.isCounting, false)
    ui.services.connections.current?.resume()
    await ui.settle()
    ui.advance(countDelayMs)
    await ui.settle()
    assert.equal(grid?.rowCount, null)
  })

  test("the rows of a run go behind the buffer on the screen, with their tables", async () => {
    const ui = await connect("select 1")
    await open(ui, orders)
    await press(ui, "2", "0", "j", "l", "z", "c")
    ui.services.connections.current?.pause()
    ui.press("R")
    await wait(ui)
    ui.press("ctrl+o")
    assert.doesNotMatch(ui.screen(), /The statement is running/)
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.equal(ui.app.state.grid === null, true)
    assert.deepEqual(sourceNames(ui), [])
    ui.press("ctrl+i")
    await ui.settle()
    assert.match(ui.screen(), / row 21 of 64 · 1 hidden column · /)
    assert.deepEqual(sourceNames(ui), ["orders"])
  })

  test("a buffer gets the keys of its table even when they are read behind another", async () => {
    const ui = openUiTest({ services: createFakeServices() })
    await ui.settle()
    ui.services.catalog.pause()
    ui.press("enter")
    await wait(ui)
    ui.update(() => openRows(ui.app, orders))
    for (let turns = 0; turns < 5; turns++) {
      await wait(ui)
    }
    assert.match(ui.screen(), /◻ +1064 /)
    ui.update((state) => openQuery(state, "select 1"))
    ui.services.catalog.resume()
    await ui.settle()
    assert.deepEqual(sourceNames(ui), [])
    ui.press("ctrl+o")
    assert.deepEqual(sourceNames(ui), ["orders"])
    assert.match(ui.screen(), /◻ id pk /)
  })

  test("opening a table never runs what was typed in its buffer", async () => {
    const ui = await connect("select 1")
    await open(ui, orders)
    const insert = "insert into orders default values"
    ui.services.shop.respond(insert, { command: "INSERT 0 1" })
    ui.update((state) => {
      state.editor.vim.replaceText(insert)
      focusPanel(state, "sql")
    })
    await press(ui, "enter")
    const before = sent(ui).length
    ui.press("ctrl+o")
    await open(ui, orders)
    assert.equal(textOf(ui), insert)
    assert.equal(ui.app.state.focus, "sql")
    assert.equal(sent(ui).length, before)
    // Its own statement runs again.
    ui.press("u")
    await open(ui, orders)
    assert.match(ui.screen(), / row 1 of 64 /)
  })

  test("a table whose rows are there can be shown while another statement runs", async () => {
    const ui = await connect("select 1")
    await open(ui, orders)
    ui.press("ctrl+o")
    ui.services.connections.current?.pause()
    ui.press("g", "5", "enter")
    await wait(ui)
    ui.update(() => openRows(ui.app, events))
    assert.match(messages(ui).join(), /A statement is still running/)
    assert.deepEqual(titles(ui), ["scratch", "orders"])
    ui.update(() => openRows(ui.app, orders))
    assert.equal(shown(ui), "orders")
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.match(ui.screen(), / row 1 of 64 /)
  })

  test("R gives the parameters the values of its own buffer", async () => {
    const ui = await connect("select id from orders where id = :id")
    const { data } = ui.services
    const values: string[] = []
    const openSource = data.open.bind(data)
    data.open = (connection, sql, params, options) => {
      values.push((params ?? []).join())
      return openSource(connection, sql, params, options)
    }
    const run = async (value: string) => {
      ui.press("enter")
      await wait(ui)
      ui.press("ctrl+u")
      ui.terminal.type(value)
      await press(ui, "enter")
    }
    await run("1001")
    ui.update((state) => {
      openQuery(state, "select total from orders where id = :id")
      focusPanel(state, "sql")
    })
    await run("1002")
    await press(ui, "g", "6", "ctrl+o", "R")
    await press(ui, "ctrl+i", "R")
    assert.deepEqual(values, ["1001", "1002", "1001", "1002"])
  })

  test("closing the interface stops reading the rows of every buffer", async () => {
    const ui = await connect("select id from orders")
    await press(ui, "enter")
    const first = ui.app.state.grid
    await open(ui, events)
    ui.app.detach()
    await ui.app.idle()
    assert.equal(first?.isClosed, true)
    assert.equal(ui.app.state.grid?.isClosed, true)
  })

  test("a buffer that a report hides cannot be closed", async () => {
    const ui = await connect("select 1")
    const { reports } = ui.services.config
    const name = reports.items.at(0)?.name ?? ""
    await command(ui, `report ${name}`)
    assert.notEqual(ui.app.state.report.opened, null)
    await command(ui, "bd")
    assert.match(messages(ui).at(-1) ?? "", /^A report hides this buffer/)
    await press(ui, "g", "6", "escape")
    assert.equal(textOf(ui), "select 1")
  })

  test("a buffer whose statement runs cannot be closed, another one can", async () => {
    const ui = await connect("select id from orders")
    ui.services.connections.current?.pause()
    ui.press("enter")
    await wait(ui)
    ui.press(":")
    ui.terminal.type("bd")
    ui.press("enter")
    assert.match(messages(ui).at(-1) ?? "", /^A statement of this buffer is still running/)
    ui.update((state) => openTable(state, "customers"))
    ui.press(":")
    ui.terminal.type("bd")
    ui.press("enter")
    await wait(ui)
    assert.deepEqual(titles(ui), ["scratch"])
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.equal(runOf(ui).results.length, 1)
  })

  test("leaving the connection closes the rows of every buffer, and the tables", async () => {
    const ui = await connect("select id from orders")
    await press(ui, "enter")
    const closes = countCloses(runOf(ui).results.at(-1)?.source)
    ui.update((state) => {
      openTable(state, "customers")
      state.editor.vim.replaceText("select 2")
      openTable(state, "products")
      openTable(state, "orders")
    })
    await press(ui, "g", "1", "x")
    assert.ok(closes() > 0)
    // What was typed stays, and so does the text on the screen.
    assert.deepEqual(titles(ui), ["scratch", "scratch [+]", "scratch"])
    assert.equal(textOf(ui), "SELECT * FROM public.orders;")
    assert.equal(ui.app.state.open, null)
    ui.press("ctrl+o")
    assert.equal(textOf(ui), "select 2")
    ui.press("ctrl+o")
    assert.deepEqual(runOf(ui).results, [])
  })
})

for (const [columns, rows] of sizes) {
  test(`a click on the name of a buffer shows it, at ${columns}x${rows}`, async () => {
    const ui = await openOrders(columns, rows)
    const { state } = ui.app
    const top = () => {
      const place = ui.terminal.find("─ 5 SQL")
      assert.ok(place)
      return place
    }
    const click = (name: string) => {
      const { x, y } = top()
      const line = ui.terminal.screen()[y] ?? ""
      ui.terminal.click(line.indexOf(` ${name} `, x) + 1, y)
    }
    ui.update((other) => openQuery(other, "select 1"))
    assert.deepEqual(titles(ui), ["orders", "scratch"])
    click("orders")
    assert.deepEqual([state.open?.kind, state.focus], ["table", "sql"])
    click("scratch")
    assert.equal(textOf(ui), "select 1")
    ui.press("ctrl+o")
    assert.equal(state.open?.kind, "table")
    // The name of the panel is not that of a buffer.
    ui.update((other) => focusPanel(other, "schema"))
    ui.terminal.click(top().x + 4, top().y)
    assert.deepEqual([state.open?.kind, state.focus], ["table", "sql"])
    // Those without room are behind the marks.
    for (let count = 0; count < 20; count++) {
      ui.update((other) => openQuery(other, `select ${count}`))
    }
    assert.match(strip(ui), / … /)
    const before = state.buffers.active
    const { x, y } = top()
    ui.terminal.click((ui.terminal.screen()[y] ?? "").indexOf("…", x), y)
    assert.ok(state.buffers.active < before)
  })
}
