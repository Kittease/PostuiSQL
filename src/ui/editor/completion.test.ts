import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, test } from "node:test"
import { timeLimit } from "../../../test/helpers/speed.ts"
import { openUiTest, type UiTest, type UiTestOptions } from "../../../test/helpers/ui.ts"
import { loadSettings, settingsFileName } from "../../config/settings.ts"
import {
  createFakeServices,
  FakeDatabase,
  type FakeServices,
  fakeColumn,
  fakeTable,
} from "../../core/fakes/index.ts"
import { themeNames } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { themes } from "../theme.ts"
import { shownPopup } from "./completion.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/editor/completion.test.ts
const asText = { serializers: [(value: string) => value] }

/** Opens the app with the focus on an empty SQL panel in insert mode, without a connection. */
function openOffline(options: UiTestOptions = {}): UiTest {
  const ui = openUiTest(options)
  ui.press("g", "5", "i")
  return ui
}

/** The same, connected to the shop. */
async function openConnected(options: UiTestOptions = {}): Promise<UiTest> {
  const ui = openUiTest(options)
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  assert.equal(ui.app.state.profile?.name, "shop-local")
  ui.press("g", "5", "i")
  return ui
}

/** The same, while the catalog that is read when connecting has not answered yet. */
async function openLoading(services: FakeServices): Promise<UiTest> {
  const ui = openUiTest({ services })
  await ui.settle()
  services.catalog.pause()
  ui.press("enter")
  // `settle` would wait for the catalog.
  while (ui.app.state.session.connection === null) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  ui.press("g", "5", "i")
  return ui
}

/** Types text as the user does, key by key, and waits for the names of the database. */
async function type(ui: UiTest, text: string): Promise<void> {
  ui.terminal.type(text)
  await ui.settle()
}

const textOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text
const isOpen = (ui: UiTest) => shownPopup(ui.app.state) !== null
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""

/** The labels of the suggestions, from the best. */
function labels(ui: UiTest): string[] {
  return shownPopup(ui.app.state)?.suggestions.map(({ label }) => label) ?? []
}

/** The label that would be accepted. */
function highlighted(ui: UiTest): string | undefined {
  const popup = shownPopup(ui.app.state)
  return popup?.suggestions[popup.highlighted]?.label
}

/** The rows of the list on the screen, without its border. */
function rowsOf(ui: UiTest): string[] {
  return ui.terminal.screen().flatMap((line) => /│ ([TCSFK] .*?) *│/.exec(line)?.[1] ?? [])
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("typing a keyword, a relation, then a column of an alias", async (t) => {
      const ui = await openConnected({ columns, rows })
      await type(ui, "sel")
      assert.deepEqual(rowsOf(ui), ["K SELECT  keyword"])
      t.assert.snapshot(ui.screen(), asText)
      await type(ui, "ect * from ")
      assert.equal(rowsOf(ui).length, 8)
      t.assert.snapshot(ui.screen(), asText)
      await type(ui, "orders o where o.")
      assert.match(rowsOf(ui)[0] ?? "", /^C id +bigint$/)
      assert.match(rowsOf(ui)[3] ?? "", /^C total +numeric\(10,2\)$/)
      t.assert.snapshot(ui.screen(), asText)
    })
  })
}

describe("opening", () => {
  test("without a connection, keywords and functions still complete", async () => {
    const ui = openOffline()
    await type(ui, "sel")
    assert.deepEqual(rowsOf(ui), ["K SELECT  keyword"])
    ui.press("tab")
    assert.equal(textOf(ui), "SELECT")
    await type(ui, " coun")
    assert.equal(highlighted(ui), "count")
    assert.match(rowsOf(ui)[0] ?? "", /^F count /)
    assert.deepEqual(messages(ui), [])
  })

  test("a space opens it only where a relation is expected", async () => {
    const ui = await openConnected()
    await type(ui, "select ")
    assert.equal(isOpen(ui), false)
    await type(ui, "* from ")
    assert.deepEqual(labels(ui).slice(0, 3), ["customers", "order_items", "orders"])
    await type(ui, "orders ")
    assert.equal(isOpen(ui), false)
    await type(ui, "join ")
    assert.equal(highlighted(ui), "customers")
  })

  test("without a connection, a space opens nothing", async () => {
    const ui = openOffline()
    await type(ui, "select * from ")
    assert.equal(isOpen(ui), false)
  })

  test("a word that is complete closes it, so that Enter breaks the line", async () => {
    const ui = await openConnected()
    await type(ui, "select")
    assert.equal(isOpen(ui), false)
    ui.press("enter")
    await type(ui, "id from orders")
    assert.equal(isOpen(ui), false)
    ui.press("enter")
    assert.equal(textOf(ui), "select\nid from orders\n")
  })

  test("nothing opens in a string, a comment or a number", async () => {
    const ui = await openConnected()
    for (const text of ["'sel", "' -- sel", "\n12"]) {
      await type(ui, text)
      assert.equal(isOpen(ui), false, text)
    }
  })

  test("the keys that enter insert mode do not open it", async () => {
    const ui = await openConnected()
    await type(ui, "sel")
    ui.press("escape", "escape")
    for (const key of ["a", "i", "A"]) {
      ui.press(key)
      assert.equal(ui.app.state.mode, "insert")
      assert.equal(isOpen(ui), false, key)
      ui.press("escape")
      assert.equal(ui.app.state.mode, "normal")
    }
  })

  test("Ctrl+Space opens it anywhere, also on a complete word", async () => {
    const ui = await openConnected()
    assert.match(hints(ui), /Ctrl\+Space suggest/)
    ui.press("ctrl+space")
    await ui.settle()
    assert.ok(labels(ui).includes("SELECT"))
    await type(ui, "select")
    assert.equal(isOpen(ui), false)
    ui.press("ctrl+space")
    assert.equal(highlighted(ui), "SELECT")
    // Also what a terminal without a keyboard protocol sends, while the list is open.
    ui.terminal.input("\x00")
    assert.equal(highlighted(ui), "SELECT")
    ui.press("tab")
    assert.equal(textOf(ui), "SELECT")
  })

  test("Ctrl+Space says when there is nothing to suggest", async () => {
    for (const ui of [openOffline(), await openConnected()]) {
      await type(ui, "-- a note")
      assert.deepEqual(messages(ui), [])
      ui.press("ctrl+space")
      await ui.settle()
      assert.equal(isOpen(ui), false)
      assert.deepEqual(messages(ui), ["Nothing to suggest here."])
    }
  })
})

describe("the names of the database", () => {
  test("complete the list when they arrive after what was typed", async () => {
    const services = createFakeServices()
    const ui = await openLoading(services)
    ui.terminal.type("select * from ")
    ui.terminal.settle()
    assert.equal(isOpen(ui), false)
    services.catalog.resume()
    await ui.settle()
    assert.equal(highlighted(ui), "customers")
    assert.match(ui.screen(), /T customers/)
  })

  test("do not open the list when the user went on to something else", async () => {
    for (const keys of [["escape"], ["left"], ["enter"]]) {
      const services = createFakeServices()
      const ui = await openLoading(services)
      ui.terminal.type("select * from ")
      ui.press(...keys)
      services.catalog.resume()
      await ui.settle()
      assert.equal(isOpen(ui), false, keys.join())
    }
  })

  test("keep the suggestion the user moved to", async () => {
    const services = createFakeServices()
    const ui = await openLoading(services)
    ui.terminal.type("select c")
    ui.press("ctrl+n")
    const chosen = highlighted(ui)
    services.catalog.resume()
    await ui.settle()
    assert.ok(labels(ui).includes("customer_id"))
    assert.equal(highlighted(ui), chosen)
  })

  test("are those of the connection: none are left once it is closed", async () => {
    const ui = await openConnected()
    await type(ui, "select * from ")
    assert.equal(isOpen(ui), true)
    ui.press("escape", "escape", "g", "1", "x")
    await ui.settle()
    assert.equal(ui.app.state.profile, null)
    ui.press("g", "5", "A")
    await type(ui, " ord")
    assert.ok(!labels(ui).includes("orders"))
  })

  test("read for a connection that was closed meanwhile are dropped without a message", async () => {
    const services = createFakeServices()
    const ui = await openLoading(services)
    ui.terminal.type("sel")
    ui.press("escape", "escape", "g", "1", "x")
    services.catalog.resume()
    await ui.settle()
    assert.equal(ui.app.state.completion.catalog, null)
    assert.deepEqual(messages(ui), ["Disconnected from shop-local."])
  })

  test("follow a refresh of the catalog", async () => {
    const services = createFakeServices(
      new FakeDatabase({ name: "shop", tables: [], foreignKeys: [], enums: [] }),
    )
    const ui = await openConnected({ services })
    await type(ui, "select * from ")
    const { connection } = ui.app.state.session
    assert.ok(connection)
    const columns = [fakeColumn("id", "bigint")]
    services.shop.tables.push(fakeTable({ oid: 1, name: "invoices", columns, rows: [] }))
    await services.catalog.refresh(connection)
    await type(ui, "inv")
    assert.equal(highlighted(ui), "invoices")
  })

  test("that cannot be read are reported once, and read again when the user asks", async () => {
    const services = createFakeServices()
    // The schema panel reads them first, when connecting, and has a message of its own.
    services.catalog.failNext(new Error("The server is busy."))
    services.catalog.failNext(new Error("The server is busy."))
    const ui = await openConnected({ services })
    const reports = () => messages(ui).filter((message) => /are not suggested/.test(message))
    await type(ui, "select * from ord")
    assert.deepEqual(reports(), ["Tables and columns are not suggested: The server is busy."])
    assert.ok(!labels(ui).includes("orders"))
    ui.press("ctrl+space")
    await ui.settle()
    assert.ok(labels(ui).includes("orders"))
    assert.equal(reports().length, 1)
  })

  test("are drawn without the characters that could move the cursor", async () => {
    const columns = [fakeColumn("id", "bigint")]
    const table = fakeTable({ oid: 1, name: "ord\x1b[2J\ners", columns, rows: [] })
    const services = createFakeServices(
      new FakeDatabase({ name: "shop", tables: [table], foreignKeys: [], enums: [] }),
    )
    const ui = await openConnected({ services })
    await type(ui, "table ")
    assert.match(ui.screen(), /T "ord\\x1b\[2J\\ners" +table/)
  })
})

describe("accepting", () => {
  test("replaces only what is typed of the name", async () => {
    const ui = await openConnected()
    ui.terminal.input("\x1b[200~select 1, 漢 from orders\x1b[201~")
    ui.press("escape", "0", "w", "i")
    await type(ui, "tot")
    assert.equal(highlighted(ui), "total")
    ui.press("tab")
    assert.equal(textOf(ui), "select total1, 漢 from orders")
    assert.deepEqual(ui.app.state.editor.vim.buffer.cursor, { line: 0, column: 12 })
    assert.equal(ui.app.state.mode, "insert")
    assert.equal(isOpen(ui), false)
  })

  test("Enter accepts as Tab does", async () => {
    const ui = await openConnected()
    await type(ui, "select * from cust")
    ui.press("enter")
    assert.equal(textOf(ui), "select * from customers")
  })

  test("a name between quotes is replaced with its quotes", async () => {
    const ui = await openConnected()
    ui.terminal.input('\x1b[200~select * from "" o\x1b[201~')
    ui.press("escape", "F", '"', "i")
    await type(ui, "ord")
    ui.press("ctrl+n", "tab")
    assert.equal(textOf(ui), 'select * from "orders" o')
  })

  test("is part of the undo step of what is typed", async () => {
    const ui = await openConnected()
    await type(ui, "sel")
    ui.press("tab")
    await type(ui, " * from cust")
    ui.press("tab")
    await type(ui, " c")
    ui.press("escape", "escape")
    assert.equal(ui.app.state.mode, "normal")
    const typed = "SELECT * from customers c"
    assert.equal(textOf(ui), typed)
    ui.press("u")
    assert.equal(textOf(ui), "")
    ui.press("ctrl+r")
    assert.equal(textOf(ui), typed)
  })
})

describe("the keys of the list", () => {
  test("Ctrl+n and Ctrl+p go around both ends, and the border counts", async () => {
    const ui = await openConnected()
    await type(ui, "select * from ")
    const all = labels(ui)
    assert.match(ui.screen(), new RegExp(` 1 of ${all.length} `))
    ui.press("ctrl+n", "ctrl+n")
    assert.equal(highlighted(ui), all[2])
    ui.press("ctrl+p", "ctrl+p", "ctrl+p")
    assert.equal(highlighted(ui), all.at(-1))
    assert.match(ui.screen(), new RegExp(` ${all.length} of ${all.length} `))
    // The last one is in view.
    assert.ok(
      rowsOf(ui)
        .at(-1)
        ?.includes(all.at(-1) ?? "?"),
    )
    ui.press("ctrl+n")
    assert.equal(highlighted(ui), all[0])
    assert.equal(textOf(ui), "select * from ")
  })

  test("Escape closes it first, then leaves insert mode", async () => {
    const ui = await openConnected()
    await type(ui, "sel")
    assert.match(hints(ui), /^Tab accept · Ctrl\+n Ctrl\+p choose · Esc close/)
    ui.press("escape")
    assert.equal(isOpen(ui), false)
    assert.equal(ui.app.state.mode, "insert")
    assert.equal(textOf(ui), "sel")
    ui.press("escape")
    assert.equal(ui.app.state.mode, "normal")
  })

  test("erasing updates it, down to the start of the name", async () => {
    const ui = await openConnected()
    await type(ui, "select * from orders o where o.to")
    assert.deepEqual(labels(ui)[0], "total")
    ui.press("backspace", "backspace")
    assert.equal(highlighted(ui), "id")
    ui.press("backspace")
    // `o` is a complete name.
    assert.equal(isOpen(ui), false)
    ui.press("backspace")
    assert.equal(isOpen(ui), false)
  })

  test("a motion, a paste and another panel close it", async () => {
    const actions: readonly ((ui: UiTest) => void)[] = [
      (ui) => ui.press("left"),
      (ui) => ui.terminal.input("\x1b[200~ect\x1b[201~"),
      (ui) => ui.update((state) => focusPanel(state, "results")),
      (ui) => ui.update((state) => openObject(state, { kind: "query", title: "other" }, "sel")),
    ]
    for (const [index, close] of actions.entries()) {
      const ui = await openConnected()
      await type(ui, "sel")
      assert.equal(isOpen(ui), true)
      close(ui)
      assert.equal(isOpen(ui), false, `action ${index}`)
      assert.doesNotMatch(ui.screen(), /K SELECT/)
    }
  })

  test("can be changed in the settings, sequences included", async (t) => {
    const user = mkdtempSync(join(tmpdir(), "postuisql-"))
    t.after(() => rmSync(user, { recursive: true, force: true }))
    const toml = '[keys]\ncompletion.accept = "ctrl+y"\ncompletion.next = "ctrl+x n"\n'
    writeFileSync(join(user, settingsFileName), toml)
    const services = createFakeServices()
    services.config.loadedSettings = loadSettings({ user, repo: undefined })
    const ui = await openConnected({ services })
    assert.deepEqual(messages(ui), [])
    await type(ui, "select * from ")
    ui.press("ctrl+x")
    assert.equal(highlighted(ui), "customers")
    ui.press("n")
    assert.equal(highlighted(ui), "order_items")
    ui.press("ctrl+y")
    assert.equal(textOf(ui), "select * from order_items")
    await type(ui, " wher")
    ui.press("enter")
    assert.equal(textOf(ui), "select * from order_items wher\n")
  })
})

describe("drawing", () => {
  test("the line of the cursor is never covered, wherever it is", async () => {
    for (const [columns, rows] of [
      [60, 16],
      [80, 24],
      [160, 50],
    ] as const) {
      for (const zoomed of [false, true]) {
        const ui = await openConnected({ columns, rows })
        ui.press("escape")
        const count = rows + 5
        const sql = Array.from({ length: count }, () => ";").join("\n")
        ui.update((state) => {
          openObject(state, { kind: "query", title: "long" }, sql)
          state.zoomed = zoomed
        })
        let above = 0
        for (let line = 1; line <= count; line++) {
          ui.press(...String(line), "G", "A")
          await type(ui, "table ")
          const where = `line ${line} at ${columns}x${rows}`
          const { cursor } = ui.terminal.frame
          assert.ok(cursor, where)
          const screen = ui.terminal.screen()
          assert.match(screen[cursor.y] ?? "", /;table +│$/, where)
          const first = screen.findIndex((row) => row.includes("T customers"))
          assert.ok(first >= 0, where)
          above += first < cursor.y ? 1 : 0
          ui.press("escape", "escape", "u")
        }
        assert.equal(above > 0, zoomed, `${columns}x${rows}`)
      }
    }
  })

  test("it stays on the screen when the cursor is at the right edge", async () => {
    const ui = await openConnected()
    await type(ui, `select ${"1 + ".repeat(20)}1 from orders o where o.`)
    const rows = rowsOf(ui)
    assert.match(rows[0] ?? "", /^C id +bigint$/)
    assert.match(rows[6] ?? "", /^C shipped_at +timestamp with time zone$/)
  })

  for (const name of themeNames) {
    test(`the highlighted row has the colours of the cursor in the ${name} theme`, async () => {
      const ui = await openConnected({ theme: name })
      await type(ui, "select * from ")
      const at = ui.terminal.find("customers")
      const next = ui.terminal.find("order_items")
      assert.ok(at && next)
      const theme = themes[name]
      assert.equal(ui.terminal.cell(at.x, at.y).bg, theme.cursor)
      assert.equal(ui.terminal.cell(at.x, at.y).fg, theme.onCursor)
      assert.equal(ui.terminal.cell(next.x, next.y).bg, theme.overlay)
    })
  }
})

test("suggesting names in 2,000 lines draws a frame quickly", async (t) => {
  const ui = await openConnected({ columns: 160, rows: 50 })
  const statement =
    "select o.id, 'a' as b -- c\nfrom public.orders o\nwhere o.id > 1\norder by 1;\n"
  ui.update(({ editor }) => editor.vim.replaceText(statement.repeat(500)))
  ui.press("escape", "1", "0", "0", "1", "G", "O")
  await type(ui, "select o.id from orders o where ")
  const times: number[] = []
  for (let count = 0; count < 41; count++) {
    const start = performance.now()
    ui.terminal.type("o.s")
    times.push((performance.now() - start) / 3)
    assert.ok(labels(ui).includes("status"))
    ui.press("backspace", "backspace", "backspace")
    await ui.settle()
  }
  // The median, so that a pause of the machine does not fail the test.
  const time = times.sort((a, b) => a - b)[20] ?? Number.POSITIVE_INFINITY
  t.diagnostic(`${time.toFixed(2)} ms for each key and its frame`)
  assert.ok(time < timeLimit(8), `A key took ${time} ms.`)
})
