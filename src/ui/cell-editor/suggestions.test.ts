import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import { type NewValue, PgError } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { dropCellEditor } from "./cell-editor.ts"
import { searchDelayMs } from "./referenced-rows.ts"

const labels = ["pending", "paid", "shipped", "refunded", "cancelled"]
const value = (text: string | null): NewValue => ({ kind: "value", value: text })

/** Opens the rows of a statement on the sample, and edits a column of the first one. */
async function edit(sql: string, column: string, columns = 80, rows = 24): Promise<UiTest> {
  const ui = openUiTest({ columns, rows, services: createFakeServices() })
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  })
  ui.press("enter")
  ui.update((state) => focusPanel(state, "results"))
  await ui.settle()
  ui.update(({ grid }) => grid?.goToColumn(grid.columns.findIndex(({ name }) => name === column)))
  ui.update((state) => {
    state.notifications = []
  })
  ui.press("i")
  assert.notEqual(ui.app.state.cellEditor, null, ui.screen())
  return ui
}

const orders = "SELECT * FROM orders"

function editor(ui: UiTest) {
  const { cellEditor } = ui.app.state
  assert.ok(cellEditor !== null, ui.screen())
  return cellEditor
}

const listed = (ui: UiTest) => editor(ui).suggestions.items.map(({ label }) => label)
const highlighted = (ui: UiTest) =>
  editor(ui).suggestions.items[editor(ui).suggestions.highlighted]?.label ?? null
const queued = (ui: UiTest) =>
  ui.app.state.queue.changes.flatMap((change) =>
    change.kind === "update" ? change.edits.map(({ column, to }) => [column, to]) : [],
  )

/** Replaces the text of the cell. */
function retype(ui: UiTest, text: string): void {
  ui.press("end", "ctrl+u")
  ui.terminal.type(text)
}

/** Lets the search for rows start, and waits for its answer. */
async function search(ui: UiTest): Promise<void> {
  ui.advance(searchDelayMs)
  await ui.settle()
}

/** The searches that were sent. */
const searches = (ui: UiTest) =>
  (ui.services.connections.current?.statements ?? []).filter((sql) => sql.includes("ILIKE"))

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("an enum lists its labels, then the default, and filters as one types", async () => {
      const ui = await edit(orders, "status", columns, rows)
      const { items } = editor(ui).suggestions
      const values = items.filter(({ kind }) => kind === "value")
      assert.deepEqual(
        values.map(({ label }) => label),
        labels,
      )
      assert.deepEqual(
        items.slice(labels.length).map(({ kind }) => kind),
        ["default"],
      )
      const field = ui.terminal.frame.cursor
      const first = ui.terminal.find("│ pending ")
      assert.ok(field && first)
      assert.equal(first.y, field.y + 2)
      assert.match(ui.screen(), /│ DEFAULT {4}'pending'::order_status │/)
      assert.equal(highlighted(ui), null)
      retype(ui, "P")
      assert.deepEqual(listed(ui), ["pending", "paid", "shipped"])
      ui.terminal.type("a")
      assert.deepEqual(listed(ui), ["paid"])
      assert.match(ui.screen(), /Tab accept · Ctrl\+n Ctrl\+p choose · .*Ctrl\+c cancel/)
      ui.press("backspace")
      assert.deepEqual(listed(ui), ["pending", "paid", "shipped"])
      ui.press("backspace")
      assert.deepEqual(listed(ui), [...labels, "DEFAULT"])
    })

    test("a foreign key lists the rows that match, and puts the key in the cell", async () => {
      const ui = await edit(orders, "customer_id", columns, rows)
      retype(ui, "ritch")
      assert.deepEqual(listed(ui), [])
      await search(ui)
      assert.deepEqual(listed(ui), ["1", "13"])
      assert.match(ui.screen(), /│ 1 {3}Ada Ritchie │/)
      ui.press("ctrl+n", "tab")
      assert.equal(editor(ui).text, "13")
      assert.deepEqual(listed(ui), [])
      ui.press("enter")
      assert.deepEqual(queued(ui), [["customer_id", value("13")]])
    })

    test("the list is above the cell when there is no room below", async () => {
      const ui = await edit(orders, "status", columns, rows)
      ui.press("escape", "G")
      await ui.settle()
      ui.press("i")
      const { cursor } = ui.terminal.frame
      const last = ui.terminal.find("│ DEFAULT ")
      assert.ok(cursor && last)
      assert.equal(last.y, cursor.y - 2)
    })
  })
}

describe("the keys", () => {
  test("Ctrl+n and Ctrl+p choose around both ends, and Tab puts the choice in the cell", async () => {
    const ui = await edit(orders, "status")
    ui.press("ctrl+n")
    assert.equal(highlighted(ui), "pending")
    ui.press("ctrl+p")
    assert.equal(highlighted(ui), "DEFAULT")
    ui.press("ctrl+n", "ctrl+n", "ctrl+n", "tab")
    assert.equal(editor(ui).text, "shipped")
    assert.deepEqual(queued(ui), [])
    // The list is closed: the next Tab queues the value.
    ui.press("tab")
    assert.deepEqual(queued(ui), [["status", value("shipped")]])
    assert.equal(editor(ui).target.column.name, "total")
  })

  test("Ctrl+p goes to the last one first", async () => {
    const ui = await edit(orders, "status")
    ui.press("ctrl+p")
    assert.equal(highlighted(ui), "DEFAULT")
  })

  test("Enter queues the suggestion that is highlighted", async () => {
    const ui = await edit(orders, "status")
    retype(ui, "ship")
    assert.equal(highlighted(ui), "shipped")
    ui.press("enter")
    assert.equal(ui.app.state.cellEditor, null)
    assert.deepEqual(queued(ui), [["status", value("shipped")]])
  })

  test("Enter in the grid opens a cell with its list too", async () => {
    const ui = await edit(orders, "status")
    ui.press("escape", "enter")
    assert.deepEqual(listed(ui), [...labels, "DEFAULT"])
  })

  test("Escape closes the list where one is chosen, then leaves the value as it was", async () => {
    const ui = await edit(orders, "status")
    retype(ui, "ship")
    ui.press("escape")
    assert.deepEqual([editor(ui).text, listed(ui)], ["ship", []])
    ui.press("enter")
    assert.match(ui.screen(), /"ship" is not a valid order_status/)
    ui.press("escape")
    assert.equal(ui.app.state.cellEditor, null)
    // A list where nothing was chosen does not keep the editor open.
    ui.press("i", "escape")
    assert.equal(ui.app.state.cellEditor, null)
    ui.press("i", "ctrl+n", "ctrl+c")
    assert.equal(ui.app.state.cellEditor, null)
    assert.deepEqual(queued(ui), [])
  })

  test("the cursor can move in the text without changing the list", async () => {
    const ui = await edit(orders, "status")
    retype(ui, "p")
    ui.press("ctrl+n", "left", "right")
    assert.equal(highlighted(ui), "paid")
  })
})

describe("the words", () => {
  test("a boolean lists true and false", async () => {
    const ui = await edit("SELECT * FROM customers", "vip")
    assert.deepEqual(listed(ui), ["true", "false", "DEFAULT"])
    retype(ui, "fa")
    assert.deepEqual(listed(ui), ["false"])
    // The server already reads this as a value, so nothing is chosen in its place.
    assert.equal(highlighted(ui), null)
    ui.press("ctrl+n", "tab")
    assert.equal(editor(ui).text, "false")
  })

  test("a timestamp lists now(), and NULL and the default where the column has them", async () => {
    const ui = await edit(orders, "shipped_at")
    assert.deepEqual(listed(ui), [])
    retype(ui, "")
    ui.terminal.type("n")
    assert.deepEqual(listed(ui), ["now()", "NULL"])
    ui.terminal.type("ow()")
    ui.press("enter")
    assert.deepEqual(queued(ui), [["shipped_at", value("now")]])
    const created = await edit(orders, "created_at")
    created.press("ctrl+u")
    assert.deepEqual(listed(created), ["now()", "DEFAULT"])
    created.press("ctrl+n", "ctrl+n", "enter")
    assert.deepEqual(queued(created), [["created_at", { kind: "default" }]])
  })

  test("NULL is only listed where the column takes it", async () => {
    const ui = await edit("SELECT * FROM audit.events", "payload")
    retype(ui, "nu")
    assert.deepEqual(listed(ui), ["NULL"])
    ui.press("tab")
    assert.equal(editor(ui).special, "null")
    ui.press("enter")
    assert.deepEqual(queued(ui), [["payload", value(null)]])
    const total = await edit(orders, "total")
    retype(total, "nu")
    assert.deepEqual(listed(total), [])
  })

  test("a text that starts like one of them stays a text", async () => {
    for (const key of ["enter", "tab"]) {
      const ui = await edit("SELECT * FROM audit.events", "actor")
      retype(ui, "nu")
      assert.deepEqual([listed(ui), highlighted(ui)], [["NULL"], null])
      ui.press(key)
      assert.deepEqual(queued(ui), [["actor", value("nu")]])
    }
  })
})

describe("the rows of a foreign key", () => {
  test("they are searched by key too, and an id that is typed is taken as it is", async () => {
    const ui = await edit(orders, "customer_id")
    retype(ui, "2")
    await search(ui)
    assert.deepEqual(listed(ui), ["2", "20", "21", "22", "23", "24"])
    assert.equal(highlighted(ui), null)
    ui.press("enter")
    assert.deepEqual(queued(ui), [["customer_id", value("2")]])
  })

  test("a key that no row has is accepted", async () => {
    const ui = await edit(orders, "customer_id")
    retype(ui, "999")
    await search(ui)
    assert.deepEqual(listed(ui), [])
    ui.press("enter")
    assert.deepEqual(queued(ui), [["customer_id", value("999")]])
  })

  test("nothing is searched before the text changes, nor while one types", async () => {
    const ui = await edit(orders, "customer_id")
    await search(ui)
    assert.equal(searches(ui).length, 0)
    ui.press("ctrl+u")
    for (const letter of "ritch") {
      ui.terminal.type(letter)
      ui.advance(searchDelayMs - 1)
    }
    assert.equal(searches(ui).length, 0)
    await search(ui)
    assert.equal(searches(ui).length, 1)
  })

  test("a slow search never blocks typing, and is cancelled when the text changes", async () => {
    const ui = await edit(orders, "customer_id")
    const { current } = ui.services.connections
    assert.ok(current !== null)
    const signals: AbortSignal[] = []
    const transaction = current.transaction.bind(current)
    current.transaction = (run, options) => {
      if (options?.signal !== undefined) {
        signals.push(options.signal)
      }
      return transaction(run, options)
    }
    current.pause()
    retype(ui, "ada")
    ui.advance(searchDelayMs)
    assert.match(ui.screen(), /Searching customers…/)
    ui.press("ctrl+u")
    ui.terminal.type("linus")
    assert.equal(editor(ui).text, "linus")
    assert.deepEqual(
      signals.map(({ aborted }) => aborted),
      [true],
    )
    ui.advance(searchDelayMs)
    assert.deepEqual(
      signals.map(({ aborted }) => aborted),
      [true, false],
    )
    current.resume()
    await ui.settle()
    assert.deepEqual(
      editor(ui).suggestions.items.map(({ detail }) => detail.split(" ")[0]),
      ["Linus", "Linus"],
    )
    assert.equal(current.transactionState, "idle")
    assert.deepEqual(ui.app.state.notifications, [])
  })

  test("rows that come after the text was refused are listed in place of the reason", async () => {
    const ui = await edit(orders, "customer_id")
    retype(ui, "ritch")
    ui.press("enter")
    assert.match(ui.screen(), /"ritch" is not a valid bigint/)
    await search(ui)
    assert.doesNotMatch(ui.screen(), /is not a valid/)
    assert.deepEqual([listed(ui), highlighted(ui)], [["1", "13"], "1"])
  })

  test("leaving the cell cancels the search", async () => {
    for (const key of ["ctrl+c", "enter"]) {
      const ui = await edit(orders, "customer_id")
      retype(ui, "7")
      ui.press(key)
      await search(ui)
      assert.equal(searches(ui).length, 0, key)
    }
  })

  test("rows that are replaced cancel the search", async () => {
    const ui = await edit(orders, "customer_id")
    retype(ui, "ritch")
    ui.update((state) => dropCellEditor(state))
    await search(ui)
    assert.deepEqual(searches(ui), [])
  })

  test("while the rows of the next text are read, those that still match are listed", async () => {
    const ui = await edit(orders, "customer_id")
    retype(ui, "a")
    await search(ui)
    const { length } = listed(ui)
    ui.terminal.type("da")
    assert.ok(listed(ui).length > 0 && listed(ui).length < length)
    ui.press("ctrl+n")
    const chosen = highlighted(ui)
    await search(ui)
    // The row the user went to stays the chosen one.
    assert.equal(highlighted(ui), chosen)
  })

  test("a failure is told once, and the cell can still be edited", async () => {
    const ui = await edit(orders, "customer_id")
    const message = "permission denied for table customers"
    ui.services.shop.failOn(
      "ILIKE",
      new PgError({ severity: "ERROR", code: "42501", message, position: null }),
    )
    retype(ui, "ada")
    await search(ui)
    retype(ui, "5")
    await search(ui)
    assert.deepEqual(
      ui.app.state.notifications.map((one) => one.message),
      [`The rows of customers are not suggested: ${message}`],
    )
    assert.equal(searches(ui).length, 1)
    ui.press("enter")
    assert.deepEqual(queued(ui), [["customer_id", value("5")]])
  })

  test("a transaction of the user is not joined, and the cell says so", async () => {
    const ui = await edit(orders, "customer_id")
    const { current } = ui.services.connections
    assert.ok(current !== null)
    await current.query("BEGIN")
    retype(ui, "ada")
    await search(ui)
    assert.match(ui.screen(), /The rows of customers are not suggested/)
    assert.equal(searches(ui).length, 0)
    assert.equal(current.transactionState, "in-transaction")
  })
})
