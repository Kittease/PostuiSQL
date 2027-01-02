import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { widthOf } from "tui"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { parseSnippet } from "../../config/snippets.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import type { Snippet } from "../../core/index.ts"
import { openObject } from "../actions.ts"
import { showBuffer } from "../buffers/buffers.ts"
import { listNames } from "./quit.ts"

const names = ["pending", "sales/revenue", "costs"]
const original = (name: string) => `select '${name}';`
const orders = { schema: "public", name: "orders" }

interface Options {
  columns?: number
  rows?: number
}

/** The app on three snippets of the repository, none of them open. */
async function open({ columns = 80, rows = 24 }: Options = {}): Promise<UiTest> {
  const services = createFakeServices()
  services.config.snippets.items = names.map(
    (name): Snippet => parseSnippet({ scope: "repo", name }, original(name)),
  )
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  return ui
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    ui.press(key)
    await ui.settle()
  }
}

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  await press(ui, "enter")
}

/** Types in the SQL panel, then leaves it: in the editor, `q` records a macro. */
async function type(ui: UiTest, text: string): Promise<void> {
  await press(ui, "g", "5", "i")
  ui.terminal.type(text)
  await press(ui, "escape", "g", "1")
}

/** Opens snippets, and types at the start of each. */
async function change(ui: UiTest, ...changed: string[]): Promise<void> {
  for (const name of changed) {
    ui.update((state) =>
      openObject(state, { kind: "snippet", scope: "repo", name }, original(name)),
    )
    await type(ui, "-- mine ")
  }
}

/** Opens a scratch query and types in it. */
async function typeQuery(ui: UiTest): Promise<void> {
  await command(ui, "new")
  await type(ui, "select 1")
}

function queue(ui: UiTest, count: number): void {
  ui.update((state) => {
    for (let index = 0; index < count; index++) {
      state.queue.insert(orders)
    }
  })
}

const queued = (ui: UiTest) => ui.app.state.queue.changes.length
const textOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text
const fileOf = ({ services }: UiTest, name: string) =>
  services.config.snippets.items.find((item) => item.name === name)?.text
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─▀▄█\s]+/g, " ")
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const asks = (ui: UiTest) => ui.app.state.dialogs.length

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  const size = { columns, rows }
  describe(`at ${columns}x${rows}`, () => {
    test("an unsaved snippet is asked about, and Escape or Enter stays", async () => {
      for (const answer of ["escape", "enter"]) {
        const ui = await open(size)
        await change(ui, "pending")
        await command(ui, "q")
        const seen = prose(ui)
        assert.match(seen, /1 snippet is not saved: pending\./)
        assert.match(seen, /Save the snippet and quit Quit without saving › Stay/)
        await press(ui, answer)
        assert.equal(ui.stops(), 0)
        assert.equal(asks(ui), 0)
        assert.equal(textOf(ui), `-- mine ${original("pending")}`)
        assert.equal(fileOf(ui, "pending"), original("pending"))
      }
    })

    test("saving writes every file, those behind too, and quits", async () => {
      const ui = await open(size)
      await change(ui, "pending", "sales/revenue")
      await press(ui, "q")
      assert.match(prose(ui), /2 snippets are not saved: pending, sales\/revenue\./)
      await press(ui, "g", "g", "enter")
      assert.equal(ui.stops(), 1)
      assert.equal(fileOf(ui, "pending"), `-- mine ${original("pending")}\n`)
      assert.equal(fileOf(ui, "sales/revenue"), `-- mine ${original("sales/revenue")}\n`)
      assert.equal(fileOf(ui, "costs"), original("costs"))
    })

    test("quitting without saving leaves the file as it was", async () => {
      const ui = await open(size)
      await change(ui, "pending")
      await press(ui, "q", "k", "enter")
      assert.equal(ui.stops(), 1)
      assert.equal(fileOf(ui, "pending"), original("pending"))
    })

    test("queued changes offer to apply, discard or stay", async () => {
      const ui = await open(size)
      await press(ui, "enter")
      queue(ui, 2)
      await press(ui, "q")
      const seen = prose(ui)
      assert.match(seen, /2 changes not written to the database yet\./)
      assert.match(seen, /› Review and apply them Discard them and quit Stay/)
      await press(ui, "escape")
      assert.equal(ui.stops(), 0)
      assert.equal(queued(ui), 2)
      assert.equal(ui.app.state.focus, "profiles")
      await press(ui, "q", "enter")
      assert.equal(ui.stops(), 0)
      assert.equal(queued(ui), 2)
      assert.equal(ui.app.state.focus, "changes")
      assert.match(ui.screen(), /─ Review 2 changes ─/)
    })

    test("discarding the queued changes quits", async () => {
      const ui = await open(size)
      queue(ui, 1)
      await press(ui, "q", "j", "enter")
      assert.equal(ui.stops(), 1)
      assert.equal(queued(ui), 0)
    })

    test("everything at once is one question, which fits", async () => {
      const ui = await open(size)
      await change(ui, ...names)
      await typeQuery(ui)
      queue(ui, 1)
      await press(ui, "q")
      const seen = prose(ui)
      assert.match(seen, /3 snippets are not saved: pending, sales\/revenue, costs\./)
      assert.match(
        seen,
        /What you typed in scratch is not in a file: keep it with :saveas <name>\./,
      )
      assert.match(seen, /1 change not written to the database yet\./)
      for (const choice of [
        "Save the snippets, then review the changes",
        "Quit without saving",
        "› Stay",
      ]) {
        assert.ok(ui.screen().includes(choice), choice)
      }
      await press(ui, "k", "enter")
      assert.equal(ui.stops(), 1)
      assert.equal(queued(ui), 0)
      assert.equal(fileOf(ui, "costs"), original("costs"))
    })
  })
}

describe("without a question", () => {
  test("q quits when nothing was typed, or when it is saved", async () => {
    const untouched = await open()
    await press(untouched, "q")
    assert.equal(untouched.stops(), 1)

    const ui = await open()
    await change(ui, "pending")
    await command(ui, "w")
    await command(ui, "q")
    assert.equal(asks(ui), 0)
    assert.equal(ui.stops(), 1)
  })

  test("a change that was undone, a blank query and the filters of a table are not lost work", async () => {
    const ui = await open()
    await change(ui, "pending")
    await press(ui, "g", "5", "u")
    await command(ui, "new")
    await type(ui, "  ")
    await press(ui, "g", "1", "enter")
    ui.update((state) =>
      openObject(state, { kind: "table", relation: orders }, "SELECT * FROM public.orders;"),
    )
    await command(ui, "where id = 1")
    assert.match(textOf(ui), /WHERE/)
    await press(ui, "g", "1", "q")
    assert.equal(asks(ui), 0)
    assert.equal(ui.stops(), 1)
  })

  test(":q! never asks, and saves nothing", async () => {
    for (const name of ["q!", "quit!"]) {
      const ui = await open()
      await change(ui, "pending")
      await typeQuery(ui)
      queue(ui, 1)
      await command(ui, name)
      assert.equal(asks(ui), 0)
      assert.equal(ui.stops(), 1)
      assert.equal(fileOf(ui, "pending"), original("pending"))
    }
  })
})

describe("saving", () => {
  test("goes on to the review of the queued changes", async () => {
    const ui = await open()
    await press(ui, "enter")
    await change(ui, "pending")
    queue(ui, 2)
    await press(ui, "q", "g", "g", "enter")
    assert.equal(fileOf(ui, "pending"), `-- mine ${original("pending")}\n`)
    assert.equal(ui.stops(), 0)
    assert.equal(queued(ui), 2)
    assert.match(ui.screen(), /─ Review 2 changes ─/)
  })

  test("goes on to the review without showing a hidden sidebar", async () => {
    const ui = await open()
    await press(ui, "enter")
    queue(ui, 2)
    await press(ui, "ctrl+w", "s", "q", "enter")
    assert.match(ui.screen(), /─ Review 2 changes ─/)
    await press(ui, "escape")
    assert.equal(ui.app.state.focus, "results")
    assert.equal(ui.terminal.find("╭─ 6 ")?.x, 0)
  })

  test("a file that cannot be written keeps the interface open, with the reason", async () => {
    const ui = await open()
    await change(ui, "pending")
    ui.services.config.snippets.failNext(new Error("Could not save pending.sql: the disk is full"))
    await press(ui, "q", "g", "g", "enter")
    assert.equal(ui.stops(), 0)
    assert.equal(textOf(ui), `-- mine ${original("pending")}`)
    assert.match(messages(ui).join("\n"), /the disk is full/)
    // The next time asks again.
    await press(ui, "escape", "q")
    assert.equal(asks(ui), 1)
  })

  test("a file that another program changed is not replaced without a question", async () => {
    const ui = await open()
    await change(ui, "pending")
    const { snippets } = ui.services.config
    const theirs = parseSnippet({ scope: "repo", name: "pending" }, "select 'theirs';")
    snippets.items = snippets.items.map((item) => (item.name === "pending" ? theirs : item))
    await press(ui, "q", "g", "g", "enter")
    assert.match(prose(ui), /Another program changed this file/)
    await press(ui, "escape")
    assert.equal(ui.stops(), 0)
    assert.equal(fileOf(ui, "pending"), "select 'theirs';")
    assert.equal(textOf(ui), `-- mine ${original("pending")}`)
  })
})

describe("a text without a file", () => {
  test("is asked about, with how to keep it, and Enter stays", async () => {
    const ui = await open()
    await typeQuery(ui)
    await press(ui, "q")
    assert.match(prose(ui), /What you typed in scratch is not in a file/)
    assert.match(ui.screen(), /Quit without saving +\[ Stay \]/)
    await press(ui, "enter")
    assert.equal(ui.stops(), 0)
    assert.equal(textOf(ui), "select 1")
    await press(ui, "q", "y")
    assert.equal(ui.stops(), 1)
  })

  test("is found behind another buffer, and in a table", async () => {
    const ui = await open()
    ui.update((state) => openObject(state, { kind: "table", relation: orders }, "select 2;"))
    await type(ui, "-- mine ")
    await typeQuery(ui)
    await command(ui, "new")
    await press(ui, "g", "1", "q")
    assert.match(prose(ui), /What you typed in public\.orders, scratch is not in a file/)
  })

  test("is not saved with the snippets, and the answer says so", async () => {
    const ui = await open()
    await change(ui, "pending")
    await typeQuery(ui)
    await press(ui, "q")
    assert.match(prose(ui), /Save only the snippet and quit/)
    await press(ui, "g", "g", "enter")
    assert.equal(ui.stops(), 1)
    assert.equal(fileOf(ui, "pending"), `-- mine ${original("pending")}\n`)
  })
})

describe("a transaction that is open", () => {
  /** With a statement run after `BEGIN`, and a snippet that is not saved. */
  async function openTransaction(): Promise<UiTest> {
    const ui = await open()
    await press(ui, "enter")
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, "begin"))
    await press(ui, "g", "5", "enter")
    assert.equal(ui.app.state.session.connection?.transactionState, "in-transaction")
    await change(ui, "pending")
    return ui
  }
  const lastStatement = (ui: UiTest) => ui.services.connections.current?.statements.at(-1)

  test("is in the same question, and is rolled back once the snippet is saved", async () => {
    const ui = await openTransaction()
    await press(ui, "q")
    assert.match(prose(ui), /1 snippet is not saved: pending\. A transaction is open\. Quitting/)
    await press(ui, "g", "g", "enter")
    assert.equal(asks(ui), 0)
    assert.equal(ui.stops(), 1)
    assert.equal(lastStatement(ui), "ROLLBACK")
    assert.equal(fileOf(ui, "pending"), `-- mine ${original("pending")}\n`)
  })

  test("stays open with the interface", async () => {
    const ui = await openTransaction()
    await press(ui, "q", "escape")
    assert.equal(ui.app.state.session.connection?.transactionState, "in-transaction")
    assert.notEqual(lastStatement(ui), "ROLLBACK")
  })
})

test("a read-only profile asks about snippets too", async () => {
  const ui = await open()
  await press(ui, "G", "enter")
  assert.equal(ui.app.state.profile?.readOnly, true)
  await change(ui, "pending")
  await press(ui, "q", "g", "g", "enter")
  assert.equal(ui.stops(), 1)
  assert.equal(fileOf(ui, "pending"), `-- mine ${original("pending")}\n`)
})

test("the guards of others are still asked after the answer", async () => {
  const ui = await open()
  await change(ui, "pending")
  ui.app.guardQuit(() => false)
  await press(ui, "q", "k", "enter")
  assert.equal(ui.stops(), 0)
  // What was given up then is asked about again.
  await press(ui, "q")
  assert.equal(asks(ui), 1)
})

test("the names that do not fit are counted", () => {
  assert.equal(listNames(["one"]), "one")
  assert.equal(listNames(["one", "two"]), "one, two")
  const many = Array.from({ length: 30 }, (_, index) => `sales/revenue-${index}`)
  const listed = listNames(many)
  assert.match(listed, /^sales\/revenue-0, .* and \d+ more$/)
  assert.ok(widthOf(listed) <= 125, listed)
  const shown = listed.split(", ").length
  assert.ok(listed.endsWith(` and ${many.length - shown} more`), listed)
  assert.ok(widthOf(listNames(["漢字".repeat(60)])) <= 40)
})

test("the buffer on the screen stays when the question is asked", async () => {
  const ui = await open()
  await change(ui, "pending", "costs")
  ui.update((state) => showBuffer(state, 1))
  await press(ui, "q", "escape")
  assert.equal(ui.app.state.buffers.active, 1)
})
