import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import { PgError, type Value } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { focusedField, openedDialog } from "../components/dialog.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/run/parameters.test.ts
const asText = { serializers: [(value: string) => value] }

/** What was sent to the server: a statement and its values. */
type Sent = readonly [sql: string, params: readonly Value[]]

interface Editor {
  readonly ui: UiTest
  readonly sent: Sent[]
}

/** The app on the SQL panel, which holds `sql`, connected to the first sample profile. */
async function openEditor(sql: string, columns = 80, rows = 24): Promise<Editor> {
  const services = createFakeServices()
  const sent: Sent[] = []
  const { data } = services
  const open = data.open.bind(data)
  data.open = (connection, text, params = [], options = {}) => {
    sent.push([text, params])
    return open(connection, text, params, options)
  }
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  await press(ui, "g", "g", "enter")
  setText(ui, sql)
  return { ui, sent }
}

function setText(ui: UiTest, sql: string): void {
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
    const { vim } = state.editor
    // On the last statement: the header is above the first one.
    vim.moveTo(vim.buffer.positionAt(sql.length - 1))
  })
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** Types in the field that has the cursor, in place of what is there. */
function fill(ui: UiTest, value: string): void {
  ui.press("ctrl+u")
  ui.terminal.type(value)
}

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  await press(ui, "enter")
}

const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─\s]+/g, " ")

/** The form as it is drawn, and the line of the keys, without the panels around. */
function formOf(ui: UiTest): string {
  const lines = ui.terminal.screen()
  const top = lines.findIndex((line) => line.includes("╭─ Parameters"))
  const start = lines.at(top)?.indexOf("╭─ Parameters") ?? 0
  const end = lines.at(top)?.indexOf("╮", start) ?? 0
  const bottom = lines.findIndex((line, row) => row > top && line.charAt(start) === "╰")
  const box = lines.slice(top, bottom + 1).map((line) => line.slice(start, end + 1))
  return [...box, lines.at(-1)?.trim() ?? ""].join("\n")
}

/** The fields of the form that is open: label, value and error. */
function fields(ui: UiTest) {
  const dialog = openedDialog(ui.app.state)
  assert.equal(dialog?.kind, "form")
  return dialog.fields.map(({ label, value }) => [label, value])
}

const byStatus = "select id from orders where status = :status"

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`the form at ${columns}x${rows}`, async (t) => {
    const sql = `-- @param since date = yesterday or so\n-- @param status order_status\nselect id from orders where status = :status and created_at > :since and total > :total`
    const { ui } = await openEditor(sql, columns, rows)
    await press(ui, "enter")
    t.assert.snapshot(formOf(ui), asText)
    await press(ui, "enter")
    t.assert.snapshot(formOf(ui), asText)
  })
}

describe("running a statement with parameters", () => {
  test("asks once, and binds the value", async () => {
    const { ui, sent } = await openEditor(`${byStatus} or status = :status`)
    await press(ui, "enter")
    assert.deepEqual(fields(ui), [["status", ""]])
    assert.deepEqual(sent, [])
    fill(ui, "paid")
    await press(ui, "enter")
    assert.deepEqual(sent, [["select id from orders where status = $1 or status = $1", ["paid"]]])
    assert.deepEqual(ui.app.state.dialogs, [])
    const [result] = ui.app.state.run.results
    assert.equal(result?.sql, `${byStatus} or status = :status`)
    const window = await result?.source?.fetch(0, 1)
    assert.equal(window?.rows.length, 1)
  })

  test("sends a quote as it is, as a value", async () => {
    const { ui, sent } = await openEditor("select id from orders where note = :note")
    ui.services.shop.respond("select id from orders where note = $1", { command: "SELECT 0" })
    await press(ui, "enter")
    fill(ui, "it's'; drop table orders; --")
    await press(ui, "enter")
    assert.deepEqual(sent, [
      ["select id from orders where note = $1", ["it's'; drop table orders; --"]],
    ])
  })

  test("Escape and Ctrl+c run nothing", async () => {
    for (const key of ["escape", "ctrl+c"]) {
      const { ui, sent } = await openEditor(byStatus)
      await press(ui, "enter")
      fill(ui, "paid")
      await press(ui, key)
      assert.deepEqual(sent, [])
      assert.deepEqual(messages(ui), [])
      assert.equal(ui.app.state.run.running, false)
      await press(ui, "enter")
      // What was typed and given up was not used.
      assert.deepEqual(fields(ui), [["status", ""]])
    }
  })

  test("asks once for the statements of a run, and gives each one its own values", async () => {
    const sql = `select id from orders where id = :id;\nselect 1;\nselect id from orders where status = :status and id = :id`
    const { ui, sent } = await openEditor(sql)
    await command(ui, "run")
    assert.deepEqual(fields(ui), [
      ["id", ""],
      ["status", ""],
    ])
    assert.match(prose(ui), /And 1 more statement\./)
    fill(ui, "7")
    ui.press("tab")
    fill(ui, "paid")
    await press(ui, "enter")
    assert.deepEqual(sent, [
      ["select id from orders where id = $1", ["7"]],
      ["select 1", []],
      ["select id from orders where status = $1 and id = $2", ["paid", "7"]],
    ])
  })

  test("asks for the values before it asks to confirm", async () => {
    const { ui, sent } = await openEditor("delete from orders returning :label")
    await press(ui, "enter")
    fill(ui, "gone")
    await press(ui, "enter")
    assert.match(prose(ui), /Run on shop-local\?/)
    await press(ui, "n")
    assert.deepEqual(sent, [])
  })

  test("a cast, a string and a comment are not parameters", async () => {
    const { ui, sent } = await openEditor("select ':a', id from orders -- :b")
    await press(ui, "enter")
    assert.equal(sent.length, 1)
  })
})

describe("the values to start with", () => {
  const header = "-- @param status text = paid\n"

  test("are the defaults of the header, then the last values used", async () => {
    const { ui, sent } = await openEditor(header + byStatus)
    await press(ui, "enter")
    assert.deepEqual(fields(ui), [["status (text)", "paid"]])
    fill(ui, "shipped")
    await press(ui, "enter")
    await press(ui, "enter")
    assert.deepEqual(fields(ui), [["status (text)", "shipped"]])
    await press(ui, "enter")
    assert.deepEqual(
      sent.map(([, params]) => params),
      [["shipped"], ["shipped"]],
    )
  })

  test("a parameter declared in another way starts from its own default", async () => {
    const { ui } = await openEditor(header + byStatus)
    await press(ui, "enter")
    fill(ui, "shipped")
    await press(ui, "enter")
    setText(ui, `-- @param status text = pending\n${byStatus}`)
    await press(ui, "enter")
    assert.deepEqual(fields(ui), [["status (text)", "pending"]])
  })

  test("the header counts for a selection below it", async () => {
    const { ui } = await openEditor(`${header}select 1;\n${byStatus}`)
    await press(ui, "V", "enter")
    assert.deepEqual(fields(ui), [["status (text)", "paid"]])
  })
})

describe("a declared type", () => {
  for (const [type, wrong, error, right] of [
    [
      "date",
      "31/12/2026",
      /"31\/12\/2026" is not a valid date\. Write it as 2026-12-30\./,
      "2026-12-31",
    ],
    ["date", "2026-02-30", /is not a valid date/, "2026-02-28"],
    ["int", "12.5", /"12\.5" is not a valid integer\. Write a whole number/, "12"],
    ["int", "3000000000", /is out of range for integer/, "-3"],
    ["numeric(10,2)", "ten", /is not a valid numeric/, "10.5"],
    ["int[]", "1,2", /is not a valid integer\[\]/, "{1,2}"],
    ["int", "", /This cannot be empty\./, "0"],
  ] as const) {
    test(`${type} refuses "${wrong}", and takes "${right}"`, async () => {
      const { ui, sent } = await openEditor(
        `-- @param value ${type}\nselect id from orders where id = :value`,
      )
      ui.services.shop.respond("select id from orders where id = $1", { command: "SELECT 0" })
      await press(ui, "enter")
      fill(ui, wrong)
      await press(ui, "enter")
      assert.match(prose(ui), error)
      assert.deepEqual(sent, [])
      fill(ui, right)
      await press(ui, "enter")
      assert.deepEqual(sent.at(0)?.[1], [right])
    })
  }

  test("an enum and a boolean are chosen, and a default is where they start", async () => {
    const { ui, sent } = await openEditor(
      "-- @param status public.order_status = paid\n-- @param all bool\nselect :status, :all",
    )
    ui.services.shop.respond("select $1, $2", { command: "SELECT 0" })
    await press(ui, "enter")
    assert.equal(focusedField(openedDialog(ui.app.state))?.kind, "choice")
    assert.deepEqual(fields(ui), [
      ["status (public.order_status)", "paid"],
      ["all (bool)", "true"],
    ])
    await press(ui, "l", "tab", "l", "enter")
    assert.deepEqual(sent.at(0)?.[1], ["shipped", "false"])
  })

  test("a default that is no label is shown and refused, not replaced", async () => {
    const { ui, sent } = await openEditor(`-- @param status order_status = payed\n${byStatus}`)
    await press(ui, "enter")
    assert.deepEqual(fields(ui), [["status (order_status)", "payed"]])
    await press(ui, "enter")
    assert.match(prose(ui), /"payed" is not a valid order_status\. Choose one of: pending, paid/)
    assert.deepEqual(sent, [])
  })

  test("empty text needs a declaration", async () => {
    const statement = "select id from orders where note = :note"
    for (const [header, runs] of [
      ["", false],
      ["-- @param note\n", false],
      ["-- @param note =\n", true],
      ["-- @param note text\n", true],
    ] as const) {
      const { ui, sent } = await openEditor(header + statement)
      ui.services.shop.respond("select id from orders where note = $1", { command: "SELECT 0" })
      await press(ui, "enter")
      await press(ui, "enter")
      assert.deepEqual(sent, runs ? [["select id from orders where note = $1", [""]]] : [], header)
    }
  })

  test("a type that is not known is left to the server", async () => {
    const { ui, sent } = await openEditor(`-- @param status mystery\n${byStatus}`)
    await press(ui, "enter")
    fill(ui, "paid")
    await press(ui, "enter")
    assert.equal(sent.length, 1)
  })
})

test("an error names the parameter, and the cursor goes to its place in the text", async () => {
  const sql = `select id\nfrom orders where status = :status and nope = 1`
  const { ui } = await openEditor(sql)
  const sent = "select id\nfrom orders where status = $1 and nope = 1"
  const message = "could not determine data type of parameter $1"
  const position = sent.indexOf("nope") + 1
  const error = new PgError({ severity: "ERROR", code: "42P18", message, position })
  ui.services.shop.failOn("nope", error)
  await press(ui, "enter")
  fill(ui, "paid")
  await press(ui, "enter")
  assert.deepEqual(messages(ui), ["could not determine data type of parameter :status"])
  const { buffer } = ui.app.state.editor.vim
  assert.equal(buffer.offsetAt(buffer.cursor), sql.indexOf("nope"))
})

describe(":params", () => {
  test("opens the form again from another panel, with the last values, and runs", async () => {
    const { ui, sent } = await openEditor(byStatus)
    await press(ui, "enter")
    fill(ui, "paid")
    await press(ui, "enter")
    ui.update((state) => focusPanel(state, "results"))
    await command(ui, "params")
    assert.deepEqual(fields(ui), [["status", "paid"]])
    fill(ui, "shipped")
    await press(ui, "enter")
    assert.deepEqual(
      sent.map(([, params]) => params),
      [["paid"], ["shipped"]],
    )
    assert.equal(ui.app.state.focus, "results")
  })

  test("runs all the statements of the last form again", async () => {
    const { ui, sent } = await openEditor(`${byStatus};\nselect 1;`)
    await command(ui, "run")
    fill(ui, "paid")
    await press(ui, "enter")
    await command(ui, "params")
    await press(ui, "enter")
    assert.equal(sent.length, 4)
  })

  test("follows the cursor to another statement, and the text when it changes", async () => {
    const { ui } = await openEditor(`select id from orders where id = :id;\n${byStatus}`)
    await press(ui, "enter")
    await press(ui, "escape")
    ui.press("g", "g")
    await command(ui, "params")
    assert.deepEqual(fields(ui), [["id", ""]])
    await press(ui, "escape")
    setText(ui, "select id from orders where id = :other")
    await command(ui, "params")
    assert.deepEqual(fields(ui), [["other", ""]])
  })

  test("says when there is nothing to ask", async () => {
    const { ui, sent } = await openEditor("select 1")
    await command(ui, "params")
    assert.match(messages(ui).join(), /The statement under the cursor has no parameter\./)
    assert.deepEqual(sent, [])
  })
})

describe("R", () => {
  const sql = "select id from orders where status = :status"
  const bound = "select id from orders where status = $1"

  test("runs the statement of the rows again with the same values, without asking", async () => {
    const { ui, sent } = await openEditor(sql)
    await press(ui, "enter")
    fill(ui, "paid")
    await press(ui, "enter")
    await press(ui, "g", "6", "3", "j", "R")
    assert.equal(openedDialog(ui.app.state), null)
    assert.deepEqual(
      new Set(sent.map(([text, params]) => JSON.stringify([text, params]))),
      new Set([JSON.stringify([bound, ["paid"]])]),
    )
    assert.equal(ui.app.state.grid?.row, 3)
    // Other values give other rows: the cursor starts again from the first one.
    await press(ui, "g", "5", "enter")
    fill(ui, "refunded")
    await press(ui, "enter")
    assert.equal(ui.app.state.grid?.row, 0)
    // A run that fails with other values leaves the rows: they come from those before.
    ui.services.shop.failOn(
      "orders",
      new PgError({ severity: "ERROR", code: "57014", message: "slow" }),
    )
    await press(ui, "enter")
    fill(ui, "cancelled")
    await press(ui, "enter")
    await press(ui, "g", "6", "R")
    assert.deepEqual(sent.at(-1), [bound, ["refunded"]])
  })

  test("tries what failed again with the same values, when there are no rows", async () => {
    const { ui, sent } = await openEditor(sql)
    ui.services.connections.current?.failNext(
      new PgError({ severity: "ERROR", code: "57014", message: "slow" }),
    )
    await press(ui, "enter")
    fill(ui, "paid")
    await press(ui, "enter")
    await press(ui, "g", "6", "R")
    assert.equal(openedDialog(ui.app.state), null)
    assert.deepEqual(sent.at(-1), [bound, ["paid"]])
    assert.notEqual(ui.app.state.run.results.length, 0)
  })
})
