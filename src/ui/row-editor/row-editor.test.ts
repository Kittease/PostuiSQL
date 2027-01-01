import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, shownTheme, type UiTest } from "../../../test/helpers/ui.ts"
import type { Change, TypeDefinition, TypeRegistry } from "../../core/index.ts"
import { postgresqlEngine } from "../../engines/postgresql/postgresql.engine.ts"
import { focusPanel, openObject } from "../actions.ts"
import { searchDelayMs } from "../cell-editor/referenced-rows.ts"
import { openSample } from "../demo.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

/** Opens `public.orders` in the grid. Its rows go from 1064 down to 1001. */
async function openOrders(columns = 80, rows = 24): Promise<UiTest> {
  const ui = openUiTest({ columns, rows })
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  return ui
}

/** Runs a statement, whose rows get the focus. */
async function run(ui: UiTest, sql: string): Promise<void> {
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  })
  ui.press("enter")
  await ui.settle()
  ui.update((state) => {
    focusPanel(state, "results")
    state.notifications = []
  })
}

async function go(ui: UiTest, keys: string): Promise<void> {
  ui.press(...keys.split(" "))
  await ui.settle()
}

function placeOf(ui: UiTest, text: string) {
  const place = ui.terminal.find(text)
  assert.ok(place, `${text} is not on the screen`)
  return place
}

/** Moves the cursor of the grid to a column. */
function goTo(ui: UiTest, name: string): void {
  ui.update(({ grid }) => grid?.goToColumn(grid.columns.findIndex((one) => one.name === name)))
}

/** The first lines of the grid: the mark of each row and its id, or `new`. */
function lines(ui: UiTest, count: number): string[] {
  const screen = ui.terminal.screen()
  const header = screen.findIndex((line) => line.includes("◻    id pk") || / id pk /.test(line))
  assert.ok(header >= 0, ui.screen())
  return screen.slice(header + 1, header + 1 + count).map((line) => {
    const [, mark = "", id = ""] = /│ ([+~-]?) *◻? +(\d+|DEFAULT) /.exec(line) ?? []
    return mark + (id === "DEFAULT" ? "new" : id)
  })
}

const queue = (ui: UiTest) => ui.app.state.queue.changes
/** The key of the row of a change, or `new`. */
const named = (change: Change) =>
  `${change.kind} ${change.kind === "insert" ? "new" : (change.key[0]?.value ?? "")}`
const queued = (ui: UiTest) => queue(ui).map(named)
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
/** The columns that the first new row of the queue has values for. */
function valuesOfInsert(ui: UiTest): Record<string, string | null> {
  const insert = queue(ui).find(({ kind }) => kind === "insert")
  assert.ok(insert?.kind === "insert")
  return Object.fromEntries(
    insert.values.map(({ column, to }) => [column, to.kind === "value" ? to.value : "DEFAULT"]),
  )
}

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("3dd queues three deletions, and u three times removes them", async () => {
      const ui = await openOrders(columns, rows)
      assert.match(ui.screen(), /i edit · o new · dd delete · /)
      ui.press("j", "3", "d", "d")
      assert.deepEqual(queued(ui), ["delete 1063", "delete 1062", "delete 1061"])
      assert.deepEqual(lines(ui, 5), ["1064", "-1063", "-1062", "-1061", "1060"])
      assert.match(ui.screen(), /3 queued/)
      ui.press("u")
      assert.deepEqual(lines(ui, 5), ["1064", "-1063", "-1062", "1061", "1060"])
      ui.press("u", "u")
      assert.deepEqual(queued(ui), [])
      assert.deepEqual(lines(ui, 3), ["1064", "1063", "1062"])
    })

    test("the mouse goes to the line that is drawn, below new rows and on them", async () => {
      const ui = await openOrders(columns, rows)
      ui.press("j", "2", "o")
      await ui.settle()
      assert.deepEqual(lines(ui, 5), ["1064", "+new", "+new", "1063", "1062"])
      const grid = ui.app.state.grid
      assert.ok(grid)
      const { x, y } = placeOf(ui, "1064 ")
      ui.terminal.click(x, y + 4)
      assert.deepEqual([grid.newRow, grid.row], [null, 2])
      ui.terminal.click(x, y + 2)
      assert.equal(grid.newRow?.row.id, queue(ui).at(1)?.id)
      // A double click edits its cell, as Enter does.
      const status = placeOf(ui, "status").x
      ui.terminal.click(status, y + 1)
      ui.terminal.click(status, y + 1)
      assert.equal(ui.app.state.cellEditor?.target.column.name, "status")
      ui.press("escape", "escape")
      // The box of a row below them is that of the row. A new row has none.
      const box = placeOf(ui, "◻").x
      ui.terminal.click(box, y + 3)
      assert.deepEqual([grid.isSelected(1), grid.selectedCount, grid.row], [true, 1, 1])
      ui.terminal.click(box, y + 1)
      assert.equal(grid.selectedCount, 1)
      assert.match(messages(ui).join(), /new row/i)
    })

    test("the wheel scrolls to the last line, and stops there", async () => {
      const ui = await openOrders(columns, rows)
      await go(ui, "G y y")
      await go(ui, "3 p")
      await go(ui, "g g")
      const { x, y } = placeOf(ui, "1064 ")
      for (let turn = 0; turn < 40; turn++) {
        ui.terminal.wheel(x, y, "down")
      }
      const drawn = lines(ui, rows)
      assert.equal(drawn.filter((line) => line === "+new").length, 3, ui.screen())
      const before = ui.screen()
      ui.terminal.wheel(x, y, "down")
      assert.equal(ui.screen(), before)
    })

    test("a deleted row is crossed out, in the colour of what is removed", async () => {
      const ui = await openOrders(columns, rows)
      ui.press("j", "d", "d", "k")
      const at = ui.terminal.find("1063")
      assert.ok(at)
      const { fg, strikethrough } = ui.terminal.cell(at.x, at.y)
      assert.deepEqual([fg, strikethrough], [shownTheme.removed, true])
    })

    test("o adds a row above the cursor, whose cells are edited as any other", async () => {
      const ui = await openOrders(columns, rows)
      ui.press("j", "o")
      assert.deepEqual(queued(ui), ["insert new"])
      assert.deepEqual(lines(ui, 3), ["1064", "+new", "1063"])
      assert.match(ui.screen(), /─ new row · /)
      goTo(ui, "customer_id")
      ui.press("i")
      ui.terminal.type("7")
      // Goes on with the status, which takes one of its labels.
      ui.press("tab")
      ui.terminal.type("lost")
      ui.press("enter")
      assert.match(ui.screen(), /"lost" is not a valid order_status/)
      ui.press("ctrl+u")
      ui.terminal.type("shipped")
      ui.press("enter")
      assert.deepEqual(valuesOfInsert(ui), { customer_id: "7", status: "shipped" })
      assert.match(ui.screen(), /\+ +DEFAULT +7 → +shipped +DEFAULT/)
      ui.press("k")
      const at = ui.terminal.find("shipped  ")
      assert.ok(at)
      assert.equal(ui.terminal.cell(at.x, at.y).fg, shownTheme.added)
    })

    test("yyp queues a copy below, without what the server numbers", async () => {
      const ui = await openOrders(columns, rows)
      // Without waiting in between, as they come when they are typed fast.
      await go(ui, "y y p")
      assert.deepEqual(lines(ui, 3), ["1064", "+new", "1063"])
      const [row = []] = ui.app.state.copy.rows?.rows ?? []
      const [, customer, status, total, currency, items, shipped, created] = row
      assert.deepEqual(valuesOfInsert(ui), {
        customer_id: customer,
        status,
        total,
        currency,
        items,
        shipped_at: shipped,
        created_at: created,
      })
      assert.deepEqual(messages(ui), ["Copied 1 row."])
    })

    test("the Changes panel flags a new row until its required columns have a value", async () => {
      const ui = await openOrders(columns, rows)
      ui.press("o", "+", "g", "3")
      assert.match(ui.screen(), /\+ ! new row needs customer_id, total, items/)
      const at = ui.terminal.find("! new row")
      assert.ok(at)
      ui.press("j")
      ui.press("g", "6")
      for (const [column, text] of [
        ["customer_id", "7"],
        ["total", "9.50"],
        ["items", "{}"],
      ] as const) {
        goTo(ui, column)
        ui.press("i")
        ui.terminal.type(text)
        ui.press("enter")
      }
      ui.press("g", "3")
      assert.match(ui.screen(), /\+ new row customer_id: 7, total: 9\.50, items: \{\}/)
      assert.doesNotMatch(ui.screen(), /! new row/)
    })
  })
}

test("the review names the columns that new rows need, once for each table", async () => {
  const ui = await openOrders()
  await go(ui, "2 o g 3 a")
  const text = ui.screen().replace(/[│\s]+/g, " ")
  assert.equal(text.split("A new row of public.orders has no value for").length, 2)
  assert.match(text, /customer_id, total, items\. The .*server will probably refuse it\./)
})

describe("dd", () => {
  test("deletes the selection, wherever it is, and clears it", async () => {
    const ui = await openOrders()
    ui.press("space", "j", "space", "G")
    await ui.settle()
    ui.press("d", "d")
    assert.deepEqual(queued(ui), ["delete 1064", "delete 1062"])
    assert.equal(ui.app.state.grid?.selectedCount, 0)
  })

  test("deletes the range being selected, and leaves the visual mode", async () => {
    const ui = await openOrders()
    ui.press("V", "2", "j", "d", "d")
    assert.deepEqual(queued(ui), ["delete 1064", "delete 1063", "delete 1062"])
    assert.match(ui.screen(), / NORMAL /)
  })

  test("drops a new row, and counts it among the lines", async () => {
    const ui = await openOrders()
    ui.press("j", "o", "k", "3", "d", "d")
    assert.deepEqual(queued(ui), ["delete 1064", "delete 1063"])
    ui.press("9", "u", "ctrl+r")
    assert.deepEqual(lines(ui, 3), ["1064", "+new", "1063"])
    ui.press("j", "d", "d")
    assert.deepEqual(queued(ui), [])
    assert.deepEqual(messages(ui), [])
    // The cursor is on the row that was below.
    assert.equal(ui.app.state.grid?.row, 1)
  })

  test("keeps what was read of the row, for a conflict to be noticed", async () => {
    const ui = await openOrders()
    ui.press("d", "d")
    const [change] = queue(ui)
    assert.ok(change?.kind === "delete")
    assert.deepEqual(change.key, [{ column: "id", value: "1064" }])
    assert.equal(change.original.length, 7)
    assert.deepEqual(change.original[1], { column: "status", value: "paid" })
  })

  test("says so when there is nothing more to delete", async () => {
    const ui = await openOrders()
    ui.press("d", "d", "d", "d")
    assert.deepEqual(queued(ui), ["delete 1064"])
    assert.deepEqual(messages(ui), ["This row is already queued for deletion."])
    ui.press("i")
    assert.equal(ui.app.state.cellEditor, null)
  })

  test("reads the rows that are not loaded, and stops at the last one", async () => {
    const ui = await openOrders()
    await run(ui, "SELECT * FROM audit.events;")
    await go(ui, "4 9 9 0 G")
    ui.press("5", "0", "d", "d")
    await ui.settle()
    assert.equal(queue(ui).length, 11)
    assert.equal(queued(ui).at(-1), "delete 5000")
  })

  test("refuses more rows than can be read", async () => {
    const ui = await openOrders()
    ui.press(..."10001dd")
    assert.deepEqual(queued(ui), [])
    assert.deepEqual(messages(ui), ["Too many rows: delete at most 10,000 at once."])
  })
})

describe("new rows in the grid", () => {
  test("the cursor goes over them, and gg and G to the ends", async () => {
    const ui = await openOrders()
    ui.press("o", "j", "j", "k", "k")
    assert.notEqual(ui.app.state.grid?.newRow, null)
    ui.press("j")
    assert.equal(ui.app.state.grid?.newRow, null)
    assert.equal(ui.app.state.grid?.row, 0)
    ui.press("g", "g")
    assert.notEqual(ui.app.state.grid?.newRow, null)
    await go(ui, "G")
    await go(ui, "y y p")
    assert.match(ui.screen(), /\+ +DEFAULT/)
    await go(ui, "g g G")
    assert.notEqual(ui.app.state.grid?.newRow, null)
    ui.press("k")
    assert.equal(ui.app.state.grid?.row, 63)
  })

  test("a count adds that many, each one a step to undo", async () => {
    const ui = await openOrders()
    ui.press("3", "o")
    assert.deepEqual(lines(ui, 4), ["+new", "+new", "+new", "1064"])
    ui.press("u")
    assert.deepEqual(lines(ui, 3), ["+new", "+new", "1064"])
  })

  test("they stay where they are when the statement runs again", async () => {
    const ui = await openOrders()
    ui.press("2", "j", "o")
    await go(ui, "R")
    assert.deepEqual(lines(ui, 4), ["1064", "1063", "+new", "1062"])
    assert.notEqual(ui.app.state.grid?.newRow, null)
  })

  test("they cannot be selected or copied, and a range goes past them", async () => {
    const ui = await openOrders()
    ui.press("j", "o", "space")
    assert.deepEqual(messages(ui), ["A new row cannot be selected."])
    ui.press("y")
    assert.match(messages(ui).join(), /This row is new: it can be copied once it is applied\./)
    ui.press("V")
    assert.equal(ui.app.state.grid?.isSelectingRange, false)
    ui.press("k", "V", "j")
    assert.equal(ui.app.state.grid?.selectedCount, 1)
    ui.press("j")
    assert.equal(ui.app.state.grid?.selectedCount, 2)
    ui.press("k", "k", "escape", "j", "j", "V", "k")
    assert.equal(ui.app.state.grid?.selectedCount, 1)
  })

  test("the cells of a new row suggest what can be put in them", async () => {
    const ui = await openOrders()
    ui.press("o")
    goTo(ui, "customer_id")
    ui.press("i")
    ui.terminal.type("ritch")
    ui.advance(searchDelayMs)
    await ui.settle()
    assert.match(ui.screen(), /│ 1 {3}Ada Ritchie │/)
    ui.press("ctrl+n", "enter")
    goTo(ui, "status")
    ui.press("i")
    ui.terminal.type("shi")
    ui.press("enter")
    assert.deepEqual(valuesOfInsert(ui), { customer_id: "13", status: "shipped" })
    // Going through a cell without choosing keeps its default.
    goTo(ui, "currency")
    ui.press("i", "enter")
    assert.deepEqual(Object.keys(valuesOfInsert(ui)), ["customer_id", "status"])
  })

  test("E edits a cell of a new row over the panels", async () => {
    const ui = await openOrders()
    ui.press("o")
    goTo(ui, "items")
    ui.press("E")
    assert.match(ui.screen(), /DEFAULT/)
    ui.press("i")
    ui.terminal.type('{"sku": "A-1"}')
    ui.press("escape", "ctrl+s")
    assert.equal(ui.app.state.valueEditor, null)
    assert.deepEqual(valuesOfInsert(ui), { items: '{"sku":"A-1"}' })
    // Nothing typed is nothing queued.
    goTo(ui, "status")
    ui.press("E", "ctrl+s")
    assert.equal(valuesOfInsert(ui).status ?? "DEFAULT", "DEFAULT")
    ui.press("u")
    assert.deepEqual(valuesOfInsert(ui), {})
  })

  test("the rows are not filtered by their values, which are not in the table", async () => {
    const ui = await openOrders()
    await go(ui, "o f")
    assert.match(messages(ui).join(), /The table does not have this new row yet/)
    assert.equal(ui.app.state.editor.vim.buffer.text, "SELECT * FROM public.orders;")
    // The one that was read is not the same grid any more: the new row comes first.
    await go(ui, "j j j l l f")
    assert.match(ui.app.state.editor.vim.buffer.text, /WHERE status = /)
    assert.equal(lines(ui, 1).at(0), "+new")
  })

  test("K shows a value that was typed, and explains a default", async () => {
    const ui = await openOrders()
    const shown = () => ui.app.state.detail?.value ?? null
    ui.press("o", "K")
    assert.equal(shown(), null)
    assert.deepEqual(messages(ui), ["The server gives this value once the row is applied."])
    goTo(ui, "currency")
    ui.press("i")
    ui.terminal.type("CHF")
    ui.press("enter", "K")
    assert.equal(shown(), "CHF")
  })

  test("Enter in the Changes panel goes to a new row", async () => {
    const ui = await openOrders()
    ui.press("5", "j", "o", "g", "g", "g", "3", "enter")
    assert.equal(ui.app.state.focus, "results")
    assert.notEqual(ui.app.state.grid?.newRow, null)
    assert.equal(ui.app.state.grid?.row, 5)
  })

  test("a search goes on from them", async () => {
    const ui = await openOrders()
    ui.press("2", "j", "o", "/")
    ui.terminal.type("1062")
    ui.press("enter")
    assert.equal(ui.app.state.grid?.row, 2)
    assert.equal(ui.app.state.grid?.newRow, null)
    ui.press("k", "n")
    assert.equal(ui.app.state.grid?.row, 2)
    assert.equal(ui.app.state.grid?.newRow, null)
    ui.press("k", "/")
    ui.terminal.type("1050")
    ui.press("escape")
    assert.notEqual(ui.app.state.grid?.newRow, null)
  })

  test("they are the only rows of a result that has none", async () => {
    const ui = await openOrders()
    await run(ui, "SELECT * FROM public.orders WHERE status = 'none';")
    assert.match(ui.screen(), /No rows/)
    ui.press("d", "d")
    assert.deepEqual(messages(ui), ["There is no row to delete."])
    ui.press("o")
    assert.doesNotMatch(ui.screen(), /No rows/)
    assert.deepEqual(lines(ui, 1), ["+new"])
    ui.press("o", "j", "d", "d")
    assert.deepEqual(queued(ui), ["insert new"])
  })

  test("more of them than the screen can hold do not keep the rows from being read", async () => {
    const ui = await openOrders()
    ui.press("6", "0", "o")
    await go(ui, "R")
    await go(ui, "6 0 j")
    assert.equal(ui.app.state.grid?.row, 0)
    assert.match(ui.screen(), / 1064 /)
  })
})

describe("p", () => {
  test("pastes the copied rows, as many times as the count", async () => {
    const ui = await openOrders()
    await go(ui, "V j y")
    ui.press("5", "j", "2", "p")
    assert.equal(queue(ui).length, 4)
    const statuses = queue(ui).map((change) =>
      change.kind === "insert" ? change.values.find(({ column }) => column === "total")?.to : null,
    )
    assert.deepEqual(statuses[0], statuses[2])
    assert.notDeepEqual(statuses[0], statuses[1])
  })

  test("says what to do without copied rows, or with those of another table", async () => {
    const ui = await openOrders()
    ui.press("p")
    assert.deepEqual(messages(ui), ["There are no rows to paste. Copy some with yy first."])
    await run(ui, "SELECT * FROM public.customers;")
    await go(ui, "y y")
    await run(ui, "SELECT * FROM public.orders;")
    ui.press("p")
    assert.deepEqual(messages(ui), [
      "Only rows copied from public.orders, with their primary key, can be pasted here.",
    ])
    assert.deepEqual(queued(ui), [])
  })
})

describe("what cannot be changed says why", () => {
  for (const [what, sql, reason] of [
    [
      "a computed result",
      "SELECT count(*) FROM public.orders;",
      "No column of the result comes from a table.",
    ],
    ["a missing key", "SELECT status FROM public.orders;", "orders.id is not in the result."],
    ["a view", "SELECT * FROM public.v_monthly_revenue;", "v_monthly_revenue is a view."],
  ] as const) {
    test(what, async () => {
      const ui = await openOrders()
      for (const keys of ["o", "dd", "p"]) {
        await run(ui, sql)
        ui.press(...keys)
        assert.deepEqual(messages(ui), [reason], keys)
      }
      assert.deepEqual(queued(ui), [])
    })
  }

  test("a value that its engine cannot write back locks its cell, its copy and its row", async (t) => {
    const types = postgresqlEngine.types
    t.mock.method(
      postgresqlEngine,
      "types",
      (definitions: readonly TypeDefinition[]): TypeRegistry => ({
        ...types(definitions),
        lockOf: (_, value) => (value === "1063" ? "its text is not known" : null),
      }),
    )
    const ui = await openOrders()
    await run(ui, "SELECT * FROM public.orders;")
    const told = (...keys: string[]) => {
      ui.update((state) => {
        state.notifications = []
      })
      ui.press(...keys)
      return messages(ui)
    }
    // The first row has no such value.
    assert.deepEqual(told("2", "d", "d"), [
      "A row was not queued for deletion. id: its text is not known.",
    ])
    assert.deepEqual(queued(ui), ["delete 1064"])
    // The key finds the row, so no cell of it can be written.
    ui.press("j")
    goTo(ui, "status")
    assert.deepEqual(told("i"), ["id: its text is not known."])
    assert.equal(ui.app.state.cellEditor, null)
    ui.press("j")
    assert.deepEqual(told("i"), [])
    assert.notEqual(ui.app.state.cellEditor, null)
  })

  test("rows with such a value cannot be pasted", async (t) => {
    const ui = await openOrders()
    await run(ui, "SELECT * FROM public.orders;")
    await go(ui, "y y p")
    assert.deepEqual(queued(ui), ["insert new"])
    const types = postgresqlEngine.types
    t.mock.method(
      postgresqlEngine,
      "types",
      (definitions: readonly TypeDefinition[]): TypeRegistry => ({
        ...types(definitions),
        lockOf: () => "its text is not known",
      }),
    )
    ui.update((state) => {
      state.notifications = []
    })
    await go(ui, "p")
    assert.deepEqual(messages(ui), [
      "The rows were not pasted. customer_id: its text is not known.",
    ])
    assert.deepEqual(queued(ui), ["insert new"])
  })

  test("a read-only profile, which has no hint for these keys", async () => {
    const ui = openUiTest()
    await ui.settle()
    ui.press("G", "enter")
    await ui.settle()
    assert.equal(ui.app.state.profile?.readOnly, true)
    await run(ui, "SELECT * FROM public.orders;")
    assert.doesNotMatch(ui.screen(), /o new|dd delete/)
    for (const keys of ["o", "dd", "p"]) {
      ui.press(...keys)
      assert.deepEqual(messages(ui), [
        "This profile is read-only. Connect with another one to edit.",
      ])
    }
    assert.deepEqual(queued(ui), [])
  })
})

describe("with several buffers", () => {
  test("Enter on a new row goes to it in the buffer of its table", async () => {
    const ui = await openOrders()
    await go(ui, "j j o")
    const [insert] = queue(ui)
    const { state } = ui.app
    await run(ui, "SELECT * FROM products")
    assert.equal(state.grid?.newRow ?? null, null)
    await go(ui, "g 3 G enter")
    assert.deepEqual(state.open, {
      kind: "table",
      relation: { schema: "public", name: "orders" },
    })
    assert.equal(state.focus, "results")
    assert.equal(state.grid?.newRow?.row.id, insert?.id)
    assert.deepEqual(lines(ui, 4), ["1064", "1063", "+new", "1062"])
  })

  test("a new row keeps its place when another buffer was shown", async () => {
    const ui = await openOrders()
    await go(ui, "j j o")
    const before = lines(ui, 4)
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }))
    ui.press("ctrl+o")
    assert.deepEqual(lines(ui, 4), before)
    assert.notEqual(ui.app.state.grid?.newRow ?? null, null)
  })

  test("rows copied in one buffer are pasted in another one of the same table", async () => {
    const ui = await openOrders()
    await run(ui, "SELECT * FROM orders")
    await go(ui, "y y")
    ui.press("ctrl+o")
    ui.update((state) => focusPanel(state, "results"))
    await go(ui, "p")
    assert.deepEqual(queued(ui), ["insert new"])
    assert.deepEqual(lines(ui, 3), ["1064", "+new", "1063"])
  })
})
