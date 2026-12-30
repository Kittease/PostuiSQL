import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import type { NewValue } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { openSample } from "../demo.ts"
import { darkTheme } from "../theme.ts"

const value = (text: string | null): NewValue => ({ kind: "value", value: text })

/** Opens `public.orders` in the grid. The first row is 1064, a paid order. */
async function openOrders(columns = 80, rows = 24): Promise<UiTest> {
  const ui = openUiTest({ columns, rows })
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  return ui
}

/** Starts a statement from the SQL panel, then goes to the results without waiting for them. */
function start(ui: UiTest, sql: string): void {
  ui.update((state) => {
    if (state.open === null) {
      openObject(state, { kind: "query", title: "scratch" })
    }
    state.editor.vim.replaceText(sql)
    focusPanel(state, "sql")
  })
  ui.press("enter")
  ui.update((state) => focusPanel(state, "results"))
}

/** Connects to a profile of the sample and runs a statement, whose rows get the focus. */
async function openRows(sql: string, profile: "shop-local" | "shop-prod" = "shop-local") {
  const ui = openUiTest()
  await ui.settle()
  ui.press(profile === "shop-prod" ? "G" : "0", "enter")
  await ui.settle()
  assert.equal(ui.app.state.profile?.name, profile)
  start(ui, sql)
  await ui.settle()
  assert.ok(ui.app.state.grid !== null, ui.screen())
  ui.update((state) => {
    state.notifications = []
  })
  return ui
}

/** Moves the cursor of the grid to a column. */
function goTo(ui: UiTest, name: string): void {
  ui.update(({ grid }) => grid?.goToColumn(grid.columns.findIndex((one) => one.name === name)))
}

/** Replaces the text of the open editor. */
function retype(ui: UiTest, text: string): void {
  ui.press("end", "ctrl+u")
  ui.terminal.type(text)
}

const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const isEditing = (ui: UiTest) => ui.app.state.cellEditor !== null
const mark = (ui: UiTest, id: string) =>
  new RegExp(`│ ([+~-]) ◻ +${id} `).exec(ui.screen())?.[1] ?? null

/** The edits in the queue, by the key of their row. */
function edits(ui: UiTest) {
  return ui.app.state.queue.changes.map((change) =>
    change.kind === "update" ? [change.key[0]?.value, change.edits] : [change.kind],
  )
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("Enter queues the value, which the grid shows as changed", async () => {
      for (const key of ["i", "enter"]) {
        const ui = await openOrders(columns, rows)
        goTo(ui, "status")
        ui.press(key)
        assert.match(ui.screen(), / INSERT /)
        assert.match(ui.screen(), /Enter queue · .*Esc cancel/)
        retype(ui, "refunded")
        assert.deepEqual(edits(ui), [])
        ui.press("enter")
        assert.deepEqual(edits(ui), [
          ["1064", [{ column: "status", from: "paid", to: value("refunded") }]],
        ])
        assert.equal(isEditing(ui), false)
        assert.match(ui.screen(), / NORMAL .*1 queued/)
        assert.match(ui.screen(), /~ ◻ +1064 +19 → +refunded +348\.54/)
        ui.press("j")
        const at = ui.terminal.find("refunded")
        assert.ok(at)
        const { fg } = ui.terminal.cell(at.x, at.y)
        assert.equal(fg, darkTheme.changed)
      }
    })

    test("a value the type refuses keeps the editor open, with the reason below", async () => {
      const ui = await openOrders(columns, rows)
      goTo(ui, "status")
      ui.press("i")
      retype(ui, "abc")
      ui.press("enter")
      assert.equal(isEditing(ui), true)
      assert.deepEqual(edits(ui), [])
      const field = ui.terminal.find("abc")
      const problem = ui.terminal.find('"abc" is not a valid order_status.')
      assert.ok(field && problem)
      assert.equal(problem.y, field.y + 1)
      // On a small screen, the message starts further left to be read whole.
      assert.ok(columns === 80 ? problem.x < field.x : problem.x === field.x + 1)
      assert.match(ui.screen(), /cancelled\. /)
      ui.press("backspace")
      assert.doesNotMatch(ui.screen(), /is not a valid/)
      retype(ui, "shipped")
      ui.press("enter")
      assert.equal(edits(ui).length, 1)
    })

    test("the reason is above the cell when there is no room below", async () => {
      const ui = await openOrders(columns, rows)
      ui.press("G")
      await ui.settle()
      goTo(ui, "status")
      ui.press("i")
      retype(ui, "abc")
      ui.press("enter")
      const field = ui.terminal.find("abc ")
      const problem = ui.terminal.find('"abc" is not')
      const end = ui.terminal.find("cancelled.")
      assert.ok(field && problem && end)
      assert.ok(problem.y < field.y && end.y === field.y - 1)
    })

    test("a long value has the room it needs, up to the whole grid", async () => {
      const ui = await openOrders(columns, rows)
      goTo(ui, "items")
      ui.press("i")
      const text = `{"note": "${"0123456789".repeat(30)}"}`
      retype(ui, text)
      const { cursor } = ui.terminal.frame
      assert.ok(cursor)
      assert.match(ui.terminal.screen()[cursor.y] ?? "", /│ {3}◻ \d+.*9"}/)
      ui.press("home")
      assert.match(ui.terminal.screen()[cursor.y] ?? "", /│ {3}◻ \{"note": "0123/)
      ui.press("enter")
      assert.deepEqual(edits(ui)[0]?.[1], [
        { column: "items", from: '{"qty": 4, "sku": "DK-15"}', to: value(text) },
      ])
    })
  })
}

test("Escape and Ctrl+c leave the value as it was", async () => {
  for (const key of ["escape", "ctrl+c"]) {
    const ui = await openOrders()
    goTo(ui, "status")
    ui.press("i")
    retype(ui, "refunded")
    ui.press(key)
    assert.equal(isEditing(ui), false)
    assert.deepEqual(edits(ui), [])
    assert.match(ui.screen(), /◻ +1064 +19 → +paid /)
  }
})

test("the cursor moves in the text, and letters are never keys of the grid", async () => {
  const ui = await openOrders()
  goTo(ui, "total")
  ui.press("i", "home", "right", "backspace", "1", "end", "left", "delete", "9")
  assert.equal(ui.app.state.cellEditor?.text, "148.59")
  ui.terminal.type("jq?:/")
  assert.equal(ui.app.state.cellEditor?.text, "148.59jq?:/")
  assert.equal(ui.app.state.grid?.row, 0)
  assert.equal(ui.stops(), 0)
})

test("setting the value back to the original removes the mark", async () => {
  const ui = await openOrders()
  goTo(ui, "status")
  for (const [text, expected] of [
    ["refunded", "~"],
    ["paid", null],
  ] as const) {
    ui.press("i")
    retype(ui, text)
    ui.press("enter")
    assert.equal(mark(ui, "1064"), expected)
  }
  assert.deepEqual(edits(ui), [])
})

test("u then Ctrl+r restores the mark and the value", async () => {
  const ui = await openOrders()
  goTo(ui, "status")
  ui.press("i")
  retype(ui, "refunded")
  ui.press("enter", "u")
  assert.equal(mark(ui, "1064"), null)
  assert.match(ui.screen(), /1064 +19 → +paid /)
  ui.press("ctrl+r")
  assert.equal(mark(ui, "1064"), "~")
  assert.match(ui.screen(), /1064 +19 → +refunded /)
})

test("a queued value is what is edited next, and the first original is kept", async () => {
  const ui = await openOrders()
  goTo(ui, "status")
  ui.press("i")
  retype(ui, "refunded")
  ui.press("enter", "i")
  assert.equal(ui.app.state.cellEditor?.text, "refunded")
  retype(ui, "shipped")
  ui.press("enter")
  assert.deepEqual(edits(ui), [
    ["1064", [{ column: "status", from: "paid", to: value("shipped") }]],
  ])
})

test("confirming without a change queues nothing", async () => {
  const ui = await openOrders()
  for (const name of ["id", "customer_id", "status", "total", "items", "shipped_at"]) {
    goTo(ui, name)
    ui.press("i", "enter")
    assert.equal(isEditing(ui), false, name)
  }
  assert.deepEqual(edits(ui), [])
  assert.equal(ui.app.state.queue.undo(), false)
})

test("Tab queues the value and edits the next cell, up to the last one", async () => {
  const ui = await openOrders()
  goTo(ui, "status")
  ui.press("i")
  retype(ui, "refunded")
  ui.press("tab")
  assert.equal(ui.app.state.cellEditor?.text, "348.54")
  retype(ui, "x")
  ui.press("tab")
  assert.match(ui.screen(), /"x" is not a valid numeric\./)
  retype(ui, "10")
  ui.press("tab")
  assert.equal(ui.app.state.cellEditor?.target.column.name, "currency")
  assert.equal(edits(ui).length, 1)
  goTo(ui, "created_at")
  ui.press("escape", "i", "tab")
  assert.equal(isEditing(ui), false)
  assert.equal(ui.app.state.grid?.column, 7)
})

test("Tab goes past the columns that are hidden or locked", async () => {
  const ui = await openRows("SELECT action, id, at, actor FROM audit.events")
  goTo(ui, "at")
  ui.press("z", "c")
  goTo(ui, "action")
  ui.press("i", "tab")
  assert.equal(ui.app.state.cellEditor?.target.column.name, "actor")
  assert.equal(ui.app.state.grid?.column, 3)
})

describe("NULL and the default", () => {
  test("Ctrl+n puts NULL where the column takes it", async () => {
    const ui = await openOrders()
    ui.press("j")
    goTo(ui, "shipped_at")
    ui.press("i", "ctrl+n")
    assert.equal(ui.app.state.cellEditor?.special, "null")
    ui.press("enter")
    assert.deepEqual(edits(ui), [
      ["1063", [{ column: "shipped_at", from: "2026-12-30 09:35:00+00", to: value(null) }]],
    ])
    goTo(ui, "total")
    ui.press("i", "ctrl+n", "enter")
    assert.match(ui.screen(), /total cannot be NULL\. Type a value\./)
    assert.equal(isEditing(ui), true)
  })

  test("Ctrl+d puts the default of the column, when it has one", async () => {
    const ui = await openOrders()
    goTo(ui, "status")
    ui.press("i", "ctrl+d")
    assert.match(ui.screen(), /19 → +DEFAULT /)
    ui.press("enter")
    assert.deepEqual(edits(ui), [
      ["1064", [{ column: "status", from: "paid", to: { kind: "default" } }]],
    ])
    assert.match(ui.screen(), /~ ◻ +1064 +19 → +DEFAULT /)
    goTo(ui, "total")
    ui.press("i", "ctrl+d", "enter")
    assert.match(ui.screen(), /total has no default, and cannot be NULL\./)
    assert.match(ui.screen(), / DEFAULT /)
  })

  test("what is typed replaces them, and erasing them leaves an empty text", async () => {
    const ui = await openRows("SELECT * FROM audit.events")
    ui.press("6", "j")
    goTo(ui, "actor")
    ui.press("i")
    const editor = ui.app.state.cellEditor
    assert.equal(editor?.special, "null")
    ui.press("left")
    assert.equal(editor?.special, "null")
    ui.press("backspace")
    assert.deepEqual([editor?.special, editor?.text], [null, ""])
    ui.press("ctrl+n")
    ui.terminal.type("ada")
    assert.deepEqual([editor?.special, editor?.text], [null, "ada"])
    ui.press("ctrl+u", "enter")
    assert.deepEqual(edits(ui), [["7", [{ column: "actor", from: null, to: value("") }]]])
  })
})

test("a paste keeps its line breaks, shown as escapes", async () => {
  const ui = await openRows("SELECT * FROM customers")
  goTo(ui, "name")
  ui.press("i", "ctrl+u")
  ui.terminal.input("\x1b[200~Ada\r\nLovelace\tII\x1b[201~")
  assert.match(ui.screen(), /Ada\\nLovelace\\tII/)
  ui.press("enter")
  assert.deepEqual(edits(ui)[0]?.[1], [
    { column: "name", from: "Ada Ritchie", to: value("Ada\nLovelace\tII") },
  ])
})

test("a boolean is edited as a word", async () => {
  const ui = await openRows("SELECT id, vip FROM customers")
  goTo(ui, "vip")
  ui.press("i")
  const { text = "" } = ui.app.state.cellEditor ?? {}
  assert.match(text, /^(true|false)$/)
  retype(ui, text === "true" ? "no" : "yes")
  ui.press("enter", "i")
  assert.equal(ui.app.state.cellEditor?.text, text === "true" ? "false" : "true")
  retype(ui, text)
  ui.press("enter")
  assert.deepEqual(edits(ui), [])
})

describe("a cell that cannot be edited", () => {
  for (const [what, sql, column, reason] of [
    [
      "an aggregate",
      "SELECT count(*) FROM orders",
      "count",
      "The query computes this value: it is not a column of a table.",
    ],
    ["a missing key", "SELECT status FROM orders", "status", "orders.id is not in the result."],
    ["a view", "SELECT * FROM v_monthly_revenue", "month", "v_monthly_revenue is a view."],
    [
      "an identity",
      "SELECT * FROM audit.events",
      "id",
      "audit.events.id is always numbered by the server.",
    ],
  ] as const) {
    test(`${what} says why`, async () => {
      const ui = await openRows(sql)
      goTo(ui, column)
      ui.press("i")
      assert.equal(isEditing(ui), false)
      assert.deepEqual(messages(ui), [reason])
    })
  }

  test("a read-only profile refuses, and has no hint", async () => {
    const ui = await openRows("SELECT * FROM orders", "shop-prod")
    assert.doesNotMatch(ui.screen(), /i edit/)
    for (const key of ["i", "enter"]) {
      ui.press(key)
      assert.equal(isEditing(ui), false)
    }
    assert.deepEqual(messages(ui), ["This profile is read-only. Connect with another one to edit."])
  })

  test("a row queued for deletion says so", async () => {
    const ui = await openOrders()
    ui.update(({ queue }) => {
      const relation = { schema: "public", name: "orders" }
      queue.delete({ kind: "stored", relation, key: [{ column: "id", value: "1064" }] })
    })
    ui.press("i")
    assert.equal(isEditing(ui), false)
    assert.deepEqual(messages(ui), ["This row is queued for deletion: undo that to edit it."])
  })

  test("a result without rows, and tables that are not read yet, are explained", async () => {
    const empty = await openRows("SELECT * FROM orders WHERE id = 0")
    empty.press("i")
    assert.deepEqual(messages(empty), ["There is no value to edit: the result has no rows."])
    const ui = await openOrders()
    ui.update(({ schema }) => {
      schema.snapshot = null
    })
    ui.press("i")
    assert.deepEqual(messages(ui), ["The tables are still being read. Try again in a moment."])
  })
})

test("rows that are replaced while a value is typed close the editor, and say so", async () => {
  const ui = await openOrders()
  // The rows of the statement before stay on the screen while the next one runs.
  start(ui, "SELECT * FROM products")
  goTo(ui, "status")
  ui.press("i")
  assert.equal(isEditing(ui), true)
  await ui.settle()
  assert.equal(isEditing(ui), false)
  assert.ok(messages(ui).includes("The rows were replaced: the value being typed was not queued."))
  assert.match(ui.screen(), / NORMAL /)
})

for (const [key, place] of [
  ["i", "in the cell"],
  ["E", "over the panels"],
] as const) {
  test(`another buffer closes the editor ${place}, and a run that ends behind does not`, async () => {
    const ui = await openOrders()
    const isOpen = () => isEditing(ui) || ui.app.state.valueEditor !== null
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }))
    start(ui, "SELECT * FROM products")
    ui.press("ctrl+o")
    goTo(ui, "status")
    ui.press(key)
    await ui.settle()
    assert.equal(ui.app.state.run.running, false)
    assert.equal(isOpen(), true)
    assert.equal(ui.app.state.valueEditor !== null, key === "E")
    ui.update((state) => openObject(state, { kind: "query", title: "other" }))
    assert.equal(isOpen(), false)
    const lost = "The rows were replaced: the value being typed was not queued."
    assert.ok(messages(ui).includes(lost))
  })
}
