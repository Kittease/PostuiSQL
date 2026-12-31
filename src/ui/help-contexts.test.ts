// The help over everything that can hold the keys: it always answers, and gives the keys back.
import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import { describe, test } from "node:test"
import { timeLimit } from "../../test/helpers/speed.ts"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { prompt } from "./components/dialog.ts"
import { openSample } from "./demo.ts"
import { shownPopup } from "./editor/completion.ts"
import { openHelp } from "./help.ts"
import { displayKeys } from "./keymap/keys.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

type Size = (typeof sizes)[number]

/** The app with the rows of a table, and the focus on them. */
async function openRows([columns, rows]: Size = sizes[0]): Promise<UiTest> {
  const ui = openUiTest({ columns, rows })
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  assert.equal(ui.app.state.focus, "results")
  return ui
}

async function go(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  await go(ui, "enter")
}

const sqlOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text

/** Something that has the keys, and what shows that the next one reaches it. */
interface Place {
  readonly name: string
  readonly reach: (ui: UiTest) => Promise<void>
  /** Presses one key, and fails unless it did what it does there. */
  readonly next: (ui: UiTest) => void
  /** Whether `?` opens the help there. Otherwise it is text, or not a key of what is in front. */
  readonly opens?: boolean
}

const places: readonly Place[] = [
  {
    name: "the grid",
    opens: true,
    reach: async () => {},
    next: (ui) => {
      ui.press("j")
      assert.equal(ui.app.state.grid?.row, 1)
    },
  },
  {
    name: "a count",
    opens: true,
    reach: (ui) => go(ui, "5"),
    next: (ui) => {
      // The count is dropped with the help, and does not come back.
      ui.press("j")
      assert.equal(ui.app.state.grid?.row, 1)
    },
  },
  {
    name: "a range of rows",
    reach: (ui) => go(ui, "V"),
    next: (ui) => {
      ui.press("j")
      assert.equal(ui.app.state.grid?.row, 1)
      assert.equal(ui.app.state.grid?.isSelectingRange, true)
    },
  },
  {
    name: "the search of the grid",
    reach: (ui) => go(ui, "/"),
    next: (ui) => {
      ui.press("x")
      assert.equal(ui.app.state.searching?.pattern(), "x")
    },
  },
  {
    name: "a list",
    opens: true,
    reach: (ui) => go(ui, "g", "1"),
    next: (ui) => {
      const before = ui.app.state.profiles.list.cursor
      ui.press("j")
      assert.notEqual(ui.app.state.profiles.list.cursor, before)
    },
  },
  {
    name: "the editor in normal mode",
    opens: true,
    reach: (ui) => go(ui, "g", "5"),
    next: (ui) => {
      ui.press("l")
      assert.equal(ui.app.state.editor.vim.buffer.cursor.column, 1)
    },
  },
  {
    name: "the editor in insert mode",
    reach: (ui) => go(ui, "g", "5", "i"),
    next: (ui) => {
      ui.press("x")
      assert.match(sqlOf(ui), /^xSELECT/)
    },
  },
  {
    name: "the editor in visual mode",
    reach: (ui) => go(ui, "g", "5", "v"),
    next: (ui) => {
      ui.press("d")
      assert.match(sqlOf(ui), /^ELECT/)
    },
  },
  {
    name: "the suggestions of the editor",
    reach: async (ui) => {
      ui.press("g", "5", "O")
      ui.terminal.type("sel")
      await ui.settle()
      assert.notEqual(shownPopup(ui.app.state), null)
    },
    next: (ui) => {
      ui.press("tab")
      assert.match(sqlOf(ui), /^SELECT\s*\n/i)
    },
  },
  {
    name: "the command line",
    reach: (ui) => go(ui, ":"),
    next: (ui) => {
      ui.press("w")
      assert.equal(ui.app.state.commandLine.typed?.text, "w")
    },
  },
  {
    name: "the editor of a cell",
    reach: async (ui) => {
      await go(ui, "l", "l", "i")
      assert.notEqual(ui.app.state.cellEditor, null)
    },
    next: (ui) => {
      ui.press("escape")
      assert.equal(ui.app.state.cellEditor, null)
    },
  },
  {
    name: "the value of a cell",
    reach: (ui) => go(ui, "K"),
    next: (ui) => {
      ui.press("escape")
      assert.equal(ui.app.state.detail, null)
    },
  },
  {
    name: "the theme picker",
    reach: (ui) => command(ui, "theme"),
    next: (ui) => {
      ui.press("escape")
      assert.equal(ui.app.state.themePicker, null)
    },
  },
  {
    name: "the last messages",
    reach: (ui) => command(ui, "messages"),
    next: (ui) => {
      ui.press("escape")
      assert.equal(ui.app.state.messages.opened, null)
    },
  },
  {
    name: "the review",
    reach: async (ui) => {
      ui.update(({ queue }) => {
        const relation = { schema: "public", name: "orders" }
        const key = [{ column: "id", value: "1064" }]
        const to = { kind: "value", value: "void" } as const
        queue.update({ kind: "stored", relation, key }, { column: "status", from: "paid", to })
      })
      await go(ui, "g", "3", "a")
      assert.notEqual(ui.app.state.review, null)
    },
    next: (ui) => {
      ui.press("escape")
      assert.equal(ui.app.state.review, null)
    },
  },
  {
    name: "a statement that runs",
    opens: true,
    reach: async (ui) => {
      ui.update((state) => {
        state.busy = [{ id: 1, label: "Running", since: 0, cancel: null, cancelling: false }]
      })
    },
    next: (ui) => {
      ui.press("j")
      assert.equal(ui.app.state.grid?.row, 1)
    },
  },
]

for (const size of sizes) {
  describe(`at ${size.join("x")}`, () => {
    for (const { name, reach, next, opens = false } of places) {
      test(`over ${name}, the help answers its keys and gives them back`, async () => {
        const ui = await openRows(size)
        await reach(ui)
        const before = ui.screen()
        for (const close of ["escape", "q", "?"]) {
          // As from the command line, or when something opens below the help.
          openHelp(ui.app)
          ui.app.redraw()
          ui.terminal.settle()
          ui.press("j")
          assert.equal(ui.app.state.help?.offset, 1, "The help does not scroll")
          ui.press(close)
          assert.equal(ui.app.state.help, null, `${close} does not close the help`)
          assert.equal(ui.stops(), 0)
        }
        if (!opens) {
          assert.equal(ui.screen(), before)
        } else {
          ui.press("?")
          assert.notEqual(ui.app.state.help, null)
          ui.press("escape")
        }
        next(ui)
      })
    }
  })
}

for (const line of ["help", "messages"]) {
  test(`:${line} typed while the editor selects closes with Escape`, async () => {
    const ui = await openRows()
    await go(ui, "g", "5", "v")
    const before = ui.app.state.mode
    await command(ui, line)
    const opened = () => ui.app.state.help ?? ui.app.state.messages.opened
    assert.notEqual(opened(), null)
    ui.press("escape")
    assert.equal(opened(), null)
    assert.equal(ui.app.state.mode, before)
  })
}

test("the keys of a sequence are dropped by ?, and the next ? opens the help", async () => {
  const ui = await openRows()
  for (const start of ["g", "ctrl+w"]) {
    ui.press(start, "?")
    assert.equal(ui.app.state.help, null)
    ui.press("?")
    assert.notEqual(ui.app.state.help, null)
    ui.press("escape")
  }
})

test("the history that arrives below the help waits for it", async () => {
  const ui = await openRows()
  ui.press(":")
  ui.terminal.type("history")
  // Before the file of the history is read.
  ui.press("enter", "?")
  assert.notEqual(ui.app.state.help, null)
  await ui.settle()
  assert.notEqual(ui.app.state.searching, null)
  ui.press("j", "escape")
  assert.equal(ui.app.state.help, null)
  ui.press("x")
  assert.equal(ui.app.state.searching?.pattern(), "x")
})

test("a password asked over the help takes the keys, then the help has them again", async () => {
  const ui = await openRows()
  ui.press("?")
  let password: string | null = null
  ui.app.run(async () => {
    password = await prompt(ui.app, { title: "Password for shop", kind: "password" })
  })
  await ui.settle()
  ui.terminal.type("q?j")
  await go(ui, "enter")
  assert.equal(password, "q?j")
  assert.equal(ui.app.state.help?.offset, 0)
  ui.press("j")
  assert.equal(ui.app.state.help?.offset, 1)
  ui.press("escape", "j")
  assert.equal(ui.app.state.grid?.row, 1)
})

for (const size of sizes) {
  test(`at ${size.join("x")}, the help says when a key or a click does nothing`, async () => {
    const ui = await openRows(size)
    ui.press("?")
    const opened = ui.screen()
    for (const [key, shown] of [
      ["x", "x"],
      ["enter", "Enter"],
      ["tab", "Tab"],
      ["ctrl+l", "Ctrl+l"],
    ] as const) {
      ui.press(key)
      assert.ok(ui.screen().includes(`─ ${shown} does nothing here. Esc closes. ─`), ui.screen())
    }
    ui.terminal.click(40, 12)
    assert.match(ui.screen(), /─ A click does nothing here\. Esc closes\. ─/)
    assert.match(ui.screen(), / 1-\d+ of \d+ /)
    ui.press("k")
    assert.equal(ui.screen(), opened)
    ui.press("x", "escape", "?")
    assert.equal(ui.screen(), opened)
  })
}

test("the answer of the help is cut on a narrow screen, and names the key of the user", async () => {
  const ui = await openRows()
  const { keymap } = ui.app
  keymap.unbind("help.close")
  keymap.bind("help.close", { context: "component:help", keys: "ctrl+q" })
  ui.press("?", "x")
  assert.ok(ui.screen().includes(`x does nothing here. ${displayKeys(["ctrl+q"])} closes.`))
  ui.terminal.resize(60, 16)
  ui.press("pagedown", "x", "ctrl+l")
  assert.match(ui.screen(), /╰─ Ctrl\+l does nothing here\..*… ?─* \d+-\d+ of \d+ ─╯/)
})

/** The middle of the times that some work takes, in milliseconds. */
function timeOf(work: () => void): number {
  const times: number[] = []
  while (times.length < 21) {
    const start = performance.now()
    work()
    times.push(performance.now() - start)
  }
  return times.sort((one, other) => one - other)[10] ?? Number.NaN
}

for (const size of sizes) {
  test(`at ${size.join("x")}, every frame of the help is within the budget`, async () => {
    const ui = await openRows(size)
    assert.ok(ui.app.keymap.actions().length > 200)
    // The budget of docs/spec.md, for the native executable. Node takes about as long.
    const limit = timeLimit(8)
    const opening = timeOf(() => ui.press("?", "escape"))
    assert.ok(opening <= limit, `It opens and closes in ${opening} ms`)
    ui.press("?")
    const key = timeOf(() => ui.press("j"))
    assert.ok(key <= limit, `It scrolls in ${key} ms`)
    const wheel = timeOf(() => ui.terminal.wheel(40, 12, "down"))
    assert.ok(wheel <= limit, `A turn of the wheel takes ${wheel} ms`)
  })
}
