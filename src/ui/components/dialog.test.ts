import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createAgent } from "tui/agent"
import { openUiTest, shownTheme, type UiTest } from "../../../test/helpers/ui.ts"
import { cancelledError, themeNames } from "../../core/index.ts"
import { focusPanel, notify } from "../actions.ts"
import { openSample } from "../demo.ts"
import { put } from "../draw.ts"
import { mainPanels, type PanelId, sidebarPanels } from "../state.ts"
import { themes } from "../theme.ts"
import {
  acceptDialog,
  checkForm,
  confirm,
  type DialogBody,
  type FormField,
  type FormNote,
  type FormOptions,
  form,
  inform,
  prompt,
  select,
} from "./dialog.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/components/dialog.test.ts
const asText = { serializers: [(value: string) => value] }

const sizes = [
  [80, 24],
  [160, 50],
] as const

const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""
const status = (ui: UiTest) => ui.terminal.screen().at(-2)?.trim() ?? ""

/** Asks a question, and keeps what it answers. `pending` until then. */
function ask<T>(ui: UiTest, question: () => Promise<T>): () => T | "pending" {
  let answer: T | "pending" = "pending"
  ui.app.run(async () => {
    answer = await question()
  })
  ui.terminal.settle()
  return () => answer
}

const schemas = ["public", "sales", "audit"].map((value) => ({ value, label: value }))
const sslModes = ["disable", "prefer", "require"].map((value) => ({ value, label: value }))

const profileFields: readonly FormField[] = [
  { name: "name", label: "Name", required: true },
  { name: "host", label: "Host", required: true, value: "localhost" },
  { name: "port", label: "Port", kind: "integer", value: "5432" },
  { name: "password", label: "Password", kind: "password" },
  { name: "sslmode", label: "SSL mode", kind: "choice", options: sslModes, value: "prefer" },
  { name: "readOnly", label: "Read-only", kind: "toggle" },
]

const questions: readonly (readonly [string, (ui: UiTest) => Promise<unknown>, unknown])[] = [
  ["confirm", ({ app }) => confirm(app, { title: "Drop", message: "Drop orders?" }), false],
  ["prompt", ({ app }) => prompt(app, { title: "Name" }), null],
  ["select", ({ app }) => select(app, { title: "Schema", options: schemas }), null],
  ["form", ({ app }) => form(app, { title: "New profile", fields: profileFields }), null],
]

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    for (const [name, question, cancelled] of questions) {
      test(`Escape cancels ${name} and the focus is where it was`, async () => {
        const ui = openUiTest({ columns, rows })
        await ui.settle()
        for (const panel of [...sidebarPanels, ...mainPanels] satisfies PanelId[]) {
          for (const mode of ["normal", "insert"] as const) {
            ui.update((state) => {
              focusPanel(state, panel)
              state.mode = mode
            })
            const before = ui.screen()
            const { cursor } = ui.terminal.frame
            const answer = ask(ui, () => question(ui))
            assert.notEqual(ui.screen(), before)
            ui.press("escape")
            await ui.settle()
            assert.equal(answer(), cancelled)
            assert.equal(ui.screen(), before, `${panel}, ${mode}`)
            assert.equal(ui.app.state.focus, panel)
            assert.deepEqual(ui.terminal.frame.cursor, cursor)
          }
        }
      })

      test(`${name} is drawn over the panels`, async (t) => {
        const ui = openUiTest({ columns, rows })
        await ui.settle()
        ask(ui, () => question(ui))
        t.assert.snapshot(ui.screen(), asText)
      })
    }
  })
}

test("no key reaches what is behind a dialog", async () => {
  for (const [name, question] of questions) {
    const ui = openUiTest()
    await ui.settle()
    const answer = ask(ui, () => question(ui))
    ui.press("g", "6", "+", "]", "ctrl+l", "ctrl+w", "x", "?", "q", ":")
    await ui.settle()
    const { focus, zoomed, tab, help } = ui.app.state
    assert.deepEqual(
      { focus, zoomed, tab, help },
      { focus: "profiles", zoomed: false, tab: "results", help: null },
      name,
    )
    assert.equal(answer(), "pending", name)
    assert.equal(ui.stops(), 0, name)
  }
})

test("Ctrl+c cancels a dialog too, and not the app", async () => {
  for (const [name, question, cancelled] of questions) {
    const ui = openUiTest()
    const answer = ask(ui, () => question(ui))
    ui.press("ctrl+c")
    await ui.settle()
    assert.equal(answer(), cancelled, name)
    assert.equal(ui.stops(), 0)
  }
})

test("keys typed before a dialog opens do not go on in it", () => {
  const ui = openUiTest()
  ui.press("5", "g")
  assert.match(status(ui), /5g$/)
  ask(ui, () => select(ui.app, { title: "Schema", options: schemas }))
  assert.doesNotMatch(status(ui), /5g/)
})

test("a second dialog waits for the end of the first", async () => {
  const ui = openUiTest()
  const first = ask(ui, () => prompt(ui.app, { title: "First", value: "abcdef" }))
  const second = ask(ui, () => prompt(ui.app, { title: "Second", value: "ab" }))
  assert.match(ui.screen(), /╭─ First ─/)
  assert.doesNotMatch(ui.screen(), /Second/)
  ui.press("left", "left", "enter")
  await ui.settle()
  assert.equal(first(), "abcdef")
  assert.equal(second(), "pending")
  assert.match(ui.screen(), /╭─ Second ─/)
  // The second field starts with its own cursor.
  ui.terminal.type("c")
  ui.press("enter")
  await ui.settle()
  assert.equal(second(), "abc")
})

test("an effect can ask one question after the other", async () => {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(async () => {
    const name = await prompt(ui.app, { title: "Name" })
    const sure = await confirm(ui.app, { title: "Save", message: `Save ${name}?` })
    notify(ui.app.state, sure ? `Saved ${name}.` : "Not saved.")
  })
  await ui.settle()
  ui.terminal.type("shop")
  ui.press("enter")
  await ui.settle()
  assert.match(ui.screen(), /Save shop\?/)
  ui.press("y")
  await ui.settle()
  assert.match(status(ui), /Saved shop\.$/)
})

test("a dialog is over the help, which is still there after", () => {
  const ui = openUiTest()
  ui.press("?")
  const help = ui.screen()
  ask(ui, () => confirm(ui.app, { title: "Drop", message: "Drop orders?" }))
  assert.match(ui.screen(), /Drop orders\?/)
  ui.press("n")
  assert.equal(ui.screen(), help)
})

test("a dialog that has no room to be drawn takes no key", async () => {
  const ui = openUiTest()
  const answer = ask(ui, () => confirm(ui.app, { title: "Drop", message: "Drop orders?" }))
  ui.terminal.resize(40, 10)
  assert.doesNotMatch(ui.screen(), /Drop/)
  ui.press("y", "enter", "q")
  await ui.settle()
  assert.equal(answer(), "pending")
  assert.equal(ui.stops(), 0)
  ui.terminal.resize(60, 16)
  assert.match(ui.screen(), /Drop orders\?/)
  ui.press("y")
  await ui.settle()
  assert.equal(answer(), true)
})

for (const name of themeNames) {
  test(`in the ${name} theme, no text of a dialog has the colour of its background`, () => {
    for (const [, question] of questions) {
      const ui = openUiTest({ theme: name })
      ask(ui, () => question(ui))
      const lines = ui.terminal.screen()
      const top = lines.findIndex((line) => /╭─ (Drop|Name|Schema|New profile) ─.*╮/.test(line))
      const left = lines[top]?.search(/╭─ (Drop|Name|Schema|New profile)/) ?? -1
      const right = lines[top]?.indexOf("╮", left) ?? -1
      assert.ok(top > 0 && left > 0 && right > left)
      for (let y = top; lines[y - 1]?.charAt(left) !== "╰"; y++) {
        for (let x = left; x <= right; x++) {
          const cell = ui.terminal.cell(x, y)
          const { overlay, background, cursor } = themes[name]
          assert.ok([overlay, background, cursor].includes(cell.bg), JSON.stringify(cell))
          assert.ok(cell.fg !== cell.bg || cell.fg === "default", JSON.stringify(cell))
        }
      }
    }
  })
}

describe("confirm", () => {
  test("y and n answer, Enter presses the button in brackets", async () => {
    for (const [keys, danger, expected] of [
      ["y", false, true],
      ["n", false, false],
      ["enter", false, true],
      ["tab enter", false, false],
      ["l h enter", false, true],
      ["y", true, true],
      ["enter", true, false],
      ["tab enter", true, true],
      ["left enter", true, true],
    ] as const) {
      const ui = openUiTest()
      const answer = ask(ui, () =>
        confirm(ui.app, { title: "Drop", message: "Drop orders?", yes: "Drop", danger }),
      )
      assert.ok(ui.terminal.find(danger ? "[ Cancel ]" : "[ Drop ]"))
      ui.press(...keys.split(" "))
      await ui.settle()
      assert.equal(answer(), expected, `${keys}, ${danger ? "danger" : "safe"}`)
    }
  })

  test("what cannot be undone has the colour of errors", () => {
    const ui = openUiTest()
    ask(ui, () => confirm(ui.app, { title: "Drop", message: "Drop it?", danger: true }))
    const at = ui.terminal.find("╭─ Drop")
    assert.ok(at)
    assert.equal(ui.terminal.cell(at.x, at.y).fg, shownTheme.error)
  })

  test("a long message wraps, and is cut when it does not fit", () => {
    const ui = openUiTest({ columns: 60, rows: 16 })
    ask(ui, () => confirm(ui.app, { title: "Drop", message: "漢字 and words. ".repeat(80) }))
    assert.match(ui.screen(), /…/)
    assert.match(ui.screen(), /\[ Yes \] +Cancel/)
    assert.equal(
      ui.terminal.screen()[13],
      "╰────────────────────────╯╰────────────────────────────────╯",
    )
  })

  /** That many numbered lines. */
  const lines = (rows: number, columns = 20): DialogBody => ({
    columns,
    rows,
    draw: (area, first) => {
      for (let row = 0; row < area.rect.rows; row++) {
        put(area, 0, row, `line ${first + row + 1}`)
      }
    },
  })

  test("a body is shown whole when it fits, and has nothing to scroll", () => {
    const ui = openUiTest()
    ask(ui, () => confirm(ui.app, { title: "Look", message: "Is it right?", body: lines(9) }))
    assert.match(ui.screen(), /Is it right\?/)
    assert.match(ui.screen(), /line 1 [\s\S]*line 9 /)
    assert.doesNotMatch(ui.screen(), /more/)
    assert.doesNotMatch(hints(ui), /scroll/)
  })

  test("a long body scrolls between its ends, and keeps its buttons", async () => {
    for (const [columns, rows] of [
      [60, 16],
      [80, 24],
      [160, 50],
    ] as const) {
      const ui = openUiTest({ columns, rows })
      const message = "Some words. ".repeat(60)
      const body = lines(70)
      const answer = ask(ui, () => confirm(ui.app, { title: "Look", message, body }))
      assert.match(ui.screen(), /line 1 /)
      assert.match(ui.screen(), /│ ↓ \d+ more +│/)
      assert.match(hints(ui), /j k scroll/)
      ui.press("j", "j", "k")
      assert.doesNotMatch(ui.screen(), /line 1 /)
      assert.match(ui.screen(), /line 2 [\s\S]*│ ↑ 1 more {2}↓ \d+ more +│/)
      ui.press("9", "9", "down")
      assert.match(ui.screen(), /line 70 [\s\S]*│ ↑ \d+ more +│/)
      ui.press("up")
      assert.match(ui.screen(), /line 69 [\s\S]*↓ 1 more/)
      assert.match(ui.screen(), /\[ Yes \] +Cancel/)
      ui.press("enter")
      await ui.settle()
      assert.equal(answer(), true)
    }
  })

  test("a body can be wider than a message", () => {
    const ui = openUiTest({ columns: 160, rows: 50 })
    ask(ui, () => confirm(ui.app, { title: "Look", message: "Right?", body: lines(1, 110) }))
    const top = ui.terminal.screen().find((line) => line.includes("╭─ Look ")) ?? ""
    assert.equal(/╭─ Look ─*╮/.exec(top)?.[0].length, 114)
  })

  test("what only informs has one button, which every answer but yes presses", async () => {
    for (const key of ["enter", "escape", "n", "ctrl+c"]) {
      const ui = openUiTest()
      let closed = false
      ui.app.run(async () => {
        await inform(ui.app, { title: "Import failed", message: "Row 3 is wrong.", danger: true })
        closed = true
      })
      ui.terminal.settle()
      assert.match(ui.screen(), /│ \[ Close \] +│/)
      assert.match(hints(ui), /^Enter accept · Esc cancel$/)
      ui.press("y", "tab", "h")
      await ui.settle()
      assert.equal(closed, false)
      ui.press(key)
      await ui.settle()
      assert.equal(closed, true, key)
    }
  })

  test("a guard can ask before the app closes", async () => {
    const ui = openUiTest()
    ui.app.guardQuit(() => {
      ui.app.run(async () => {
        if (await confirm(ui.app, { title: "Quit", message: "Discard the changes?" })) {
          ui.app.close()
        }
      })
      return false
    })
    ui.press("q", "n")
    await ui.settle()
    assert.equal(ui.stops(), 0)
    ui.press("q", "y")
    await ui.settle()
    assert.equal(ui.stops(), 1)
  })
})

describe("select", () => {
  const many = Array.from({ length: 40 }, (_, index) => ({
    value: String(index),
    label: `choice ${index}`,
  }))

  test("the keys of lists move, and Enter picks", async () => {
    for (const [keys, expected] of [
      ["enter", "3"],
      ["j enter", "4"],
      ["1 0 j enter", "13"],
      ["9 k enter", "0"],
      ["G enter", "39"],
      ["G j enter", "39"],
      ["g g enter", "0"],
      // Half of the 18 rows in view.
      ["ctrl+d enter", "12"],
      ["5 G enter", "4"],
      ["l", "3"],
      ["ctrl+u enter", "0"],
      ["down down up enter", "4"],
    ] as const) {
      const ui = openUiTest()
      const answer = ask(ui, () => select(ui.app, { title: "Pick", options: many, value: "3" }))
      ui.press(...keys.split(" "))
      await ui.settle()
      assert.equal(answer(), expected, keys)
    }
  })

  test("the highlighted option is always in view, and marked", () => {
    const ui = openUiTest({ columns: 60, rows: 16 })
    ask(ui, () => select(ui.app, { title: "Pick", message: "Where?", options: many }))
    for (let index = 0; index < many.length; index++) {
      assert.match(ui.screen(), new RegExp(`› choice ${index} `))
      ui.press("j")
    }
  })

  test("a search finds an option, and leaves the mode of the panels as it was", async () => {
    for (const mode of ["normal", "insert"] as const) {
      const ui = openUiTest()
      ui.update((state) => {
        state.mode = mode
      })
      const answer = ask(ui, () => select(ui.app, { title: "Pick", options: many }))
      ui.press("/")
      ui.terminal.type("E 2")
      ui.press("backspace")
      ui.press("ctrl+u")
      ui.terminal.input("\x1b[200~ce 27\x1b[201~")
      assert.match(ui.screen(), /│ \/ce 27 +│/)
      assert.match(status(ui), /^COMMAND/)
      assert.match(hints(ui), /^Enter stay on the match · Esc cancel$/)
      assert.match(ui.screen(), /› choice 27 /)
      ui.press("enter")
      assert.match(hints(ui), /^Enter open · \/ search · Esc cancel$/)
      ui.press("enter")
      await ui.settle()
      assert.equal(answer(), "27")
      assert.equal(ui.app.state.mode, mode)
      assert.match(status(ui), new RegExp(`^${mode.toUpperCase()}`))
    }
  })

  test("Escape and Ctrl+c leave the search first, then the dialog", async () => {
    for (const key of ["escape", "ctrl+c"]) {
      const ui = openUiTest()
      const answer = ask(ui, () => select(ui.app, { title: "Pick", options: many }))
      ui.press("/", "7", key)
      await ui.settle()
      assert.equal(answer(), "pending", key)
      assert.match(ui.screen(), /› choice 0 /)
      ui.press(key)
      await ui.settle()
      assert.equal(answer(), null, key)
      assert.equal(ui.stops(), 0)
    }
  })

  test("a dialog ends the search typed in a panel, where it is", async () => {
    const ui = openUiTest()
    await ui.settle()
    ui.press("/", "p", "r", "o", "d")
    const answer = ask(ui, () => select(ui.app, { title: "Pick", options: many }))
    assert.doesNotMatch(ui.screen(), /\/prod/)
    ui.press("j", "enter")
    await ui.settle()
    assert.equal(answer(), "1")
    assert.match(status(ui), /^NORMAL/)
    assert.equal(ui.app.state.profiles.list.cursor, 2)
  })

  test("an answer given by an agent also ends the search", async () => {
    const ui = openUiTest()
    await ui.settle()
    const answer = ask(ui, () => select(ui.app, { title: "Pick", options: many }))
    ui.press("/", "7")
    const { ok } = createAgent(ui.terminal).act({
      steps: [{ ref: "dialog", action: "close", args: [] }],
    })
    await ui.settle()
    assert.equal(ok, true)
    assert.equal(answer(), null)
    ui.press("j")
    assert.equal(ui.app.state.profiles.list.cursor, 1)
  })

  test("with nothing to pick, no dialog opens", async () => {
    const ui = openUiTest()
    const answer = ask(ui, () => select(ui.app, { title: "Pick", options: [] }))
    await ui.settle()
    assert.equal(answer(), null)
  })
})

describe("prompt", () => {
  test("gives the text typed, pasted and edited", async () => {
    const ui = openUiTest()
    const answer = ask(ui, () => prompt(ui.app, { title: "Name", value: "shop" }))
    assert.match(status(ui), /^INSERT/)
    ui.terminal.type(" jq?")
    ui.press("backspace", "home")
    ui.terminal.input("\x1b[200~my\nold \x1b[201~")
    ui.press("enter")
    await ui.settle()
    assert.equal(answer(), "my old shop jq")
    assert.match(status(ui), /^NORMAL/)
  })

  test("refuses an empty answer, unless it is optional", async () => {
    const ui = openUiTest()
    const answer = ask(ui, () => prompt(ui.app, { title: "Name" }))
    ui.press("enter")
    await ui.settle()
    assert.equal(answer(), "pending")
    assert.match(ui.screen(), /This cannot be empty\./)
    ui.press("escape")
    const optional = ask(ui, () => prompt(ui.app, { title: "Name", optional: true }))
    ui.press("enter")
    await ui.settle()
    assert.equal(optional(), "")
  })

  test("says what is wrong with an answer until it is changed", async () => {
    const ui = openUiTest()
    const validate = (value: string) => (value.includes("/") ? "Remove the slash." : null)
    const answer = ask(ui, () => prompt(ui.app, { title: "Name", value: "a/", validate }))
    ui.press("enter")
    await ui.settle()
    const at = ui.terminal.find("Remove the slash.")
    assert.ok(at)
    assert.equal(ui.terminal.cell(at.x, at.y).fg, shownTheme.error)
    ui.press("backspace")
    assert.equal(ui.terminal.find("Remove the slash."), null)
    ui.press("enter")
    await ui.settle()
    assert.equal(answer(), "a")
  })
})

describe("form", () => {
  test("can require a field only for some values of another one", async () => {
    const ui = openUiTest()
    const answer = ask(ui, () =>
      form(ui.app, {
        title: "Filter",
        fields: [
          { name: "check", label: "Check", kind: "toggle", value: "true" },
          { name: "value", label: "Value", requiredWhen: ({ check }) => check === "true" },
        ],
      }),
    )
    ui.press("enter")
    await ui.settle()
    assert.equal(answer(), "pending")
    assert.match(ui.screen(), /› Value .*\n.*This cannot be empty\./)
    ui.press("shift+tab", "l", "enter")
    await ui.settle()
    assert.deepEqual(answer(), { check: "false", value: "" })
  })

  /** The row and the column of the cursor, from where a label is. */
  function cursorFrom(ui: UiTest, label: string) {
    const { cursor } = ui.terminal.frame
    const at = ui.terminal.find(`› ${label}`)
    assert.ok(at, `The cursor is not on ${label}`)
    return cursor === null ? null : cursor.y - at.y
  }

  test("gives every value by name", async () => {
    const ui = openUiTest()
    const answer = ask(ui, () => form(ui.app, { title: "New profile", fields: profileFields }))
    ui.terminal.type("shop")
    ui.press("tab", "tab")
    ui.terminal.type("0 ")
    ui.press("down")
    ui.terminal.type("pa ss")
    ui.press("tab")
    assert.match(status(ui), /^NORMAL/)
    assert.match(hints(ui), /h l change · Tab next field · Enter accept · Esc cancel$/)
    ui.press("l", "j", "space")
    assert.match(ui.screen(), /SSL mode +‹ require ›/)
    assert.match(ui.screen(), /› Read-only +‹ yes ›/)
    ui.press("enter")
    await ui.settle()
    assert.deepEqual(answer(), {
      name: "shop",
      host: "localhost",
      port: "54320",
      password: "pa ss",
      sslmode: "require",
      readOnly: "true",
    })
  })

  test("the values of a choice go around both ways", () => {
    const ui = openUiTest()
    const fields: FormField[] = [
      { name: "ssl", label: "SSL", kind: "choice", options: sslModes, value: "unknown" },
    ]
    ask(ui, () => form(ui.app, { title: "SSL", fields }))
    for (const [key, shown] of [
      ["h", "require"],
      ["right", "disable"],
      ["space", "prefer"],
      ["left", "disable"],
    ] as const) {
      ui.press(key)
      assert.ok(ui.terminal.find(`‹ ${shown} ›`), `${key}: ${shown}`)
    }
  })

  for (const [columns, rows] of sizes) {
    test(`Enter puts the cursor on the first field that is wrong, at ${columns}x${rows}`, async () => {
      const ui = openUiTest({ columns, rows })
      const fields: FormField[] = [
        { name: "name", label: "Name", value: "shop" },
        { name: "port", label: "Port", kind: "integer", value: "54x" },
        { name: "host", label: "Host", required: true },
        {
          name: "copy",
          label: "Copy of",
          value: "shop",
          validate: (value, values) => (value === values.name ? "Choose another name." : null),
        },
      ]
      const answer = ask(ui, () => form(ui.app, { title: "New profile", fields }))
      ui.press("shift+tab")
      assert.equal(cursorFrom(ui, "Copy of"), 0)
      ui.press("enter")
      assert.equal(cursorFrom(ui, "Port"), 0)
      assert.match(ui.screen(), /Port +54x .*\n.* This must be a whole number\./)
      // Every field that is wrong says so, not only the first.
      assert.match(ui.screen(), /This cannot be empty\./)
      assert.match(ui.screen(), /Choose another name\./)
      ui.press("backspace")
      assert.doesNotMatch(ui.screen(), /whole number/)
      ui.press("enter")
      assert.equal(cursorFrom(ui, "Host"), 0)
      ui.terminal.type("db")
      ui.press("enter")
      assert.equal(cursorFrom(ui, "Copy of"), 0)
      ui.terminal.type("2")
      ui.press("enter")
      await ui.settle()
      assert.deepEqual(answer(), { name: "shop", port: "54", host: "db", copy: "shop2" })
    })
  }

  test("a required field refuses spaces, unless it is a password", async () => {
    const ui = openUiTest()
    const fields: FormField[] = [
      { name: "password", label: "Password", kind: "password", required: true, value: " " },
      { name: "name", label: "Name", required: true, value: " " },
    ]
    const answer = ask(ui, () => form(ui.app, { title: "Log in", fields }))
    ui.press("enter")
    assert.equal(cursorFrom(ui, "Name"), 0)
    ui.terminal.type("ada")
    ui.press("enter")
    await ui.settle()
    assert.deepEqual(answer(), { password: " ", name: " ada" })
  })

  test("without fields, no dialog opens", async () => {
    const ui = openUiTest()
    const answer = ask(ui, () => form(ui.app, { title: "Parameters", fields: [] }))
    await ui.settle()
    assert.deepEqual(answer(), {})
  })

  test("a long error is shown in full, on several lines under its field", () => {
    const ui = openUiTest()
    const error =
      '"31/12/2026" is not a valid timestamptz. Write it as 2026-12-30 13:45:30+01. Without an offset, the time zone of the session is used.'
    const fields: FormField[] = [
      { name: "since", label: "since", value: "31/12/2026", validate: () => error },
      { name: "limit", label: "limit" },
    ]
    ask(ui, () => form(ui.app, { title: "Parameters", message: "Fill them in.", fields }))
    ui.press("enter")
    const shown = ui.screen().replace(/[│╭╮╰╯─\s]+/g, " ")
    assert.ok(shown.includes(error), shown)
    assert.equal(cursorFrom(ui, "since "), 0)
  })

  test("a form longer than the screen follows the cursor", () => {
    const ui = openUiTest({ columns: 60, rows: 16 })
    const fields = Array.from(
      { length: 30 },
      (_, index): FormField => ({ name: `p${index}`, label: `param ${index}`, required: true }),
    )
    ask(ui, () => form(ui.app, { title: "Parameters", message: "Fill them in.", fields }))
    for (let index = 0; index < 30; index++) {
      assert.equal(cursorFrom(ui, `param ${index} `), 0)
      ui.press("tab")
    }
    ui.press("G")
    ui.press("tab", "enter")
    assert.equal(cursorFrom(ui, "param 1 "), 0)
    assert.match(ui.screen(), /param 1 .*\n.*This cannot be empty\./)
  })
})

describe("a text of several lines", () => {
  const fields: readonly FormField[] = [
    { name: "sql", label: "SQL", kind: "lines", required: true },
    { name: "title", label: "Title" },
  ]
  const open = (ui: UiTest, options: readonly FormField[] = fields) =>
    ask(ui, () => form(ui.app, { title: "Block", fields: options }))

  for (const [columns, rows] of sizes) {
    test(`Enter starts a line, and Tab leaves the field at ${columns}x${rows}`, async (t) => {
      const ui = openUiTest({ columns, rows })
      const answer = open(ui)
      ui.terminal.type("select 1")
      ui.press("enter")
      ui.terminal.type("from b")
      ui.press("up", "home")
      ui.terminal.type("-- a")
      ui.press("enter", "down", "end")
      ui.terminal.type("c")
      assert.doesNotMatch(hints(ui), /accept/)
      t.assert.snapshot(ui.screen(), asText)
      ui.press("tab")
      assert.match(hints(ui), /Enter accept/)
      ui.terminal.type("T")
      ui.press("enter")
      await ui.settle()
      assert.deepEqual(answer(), { sql: "-- a\nselect 1\nfrom bc", title: "T" })
    })
  }

  test("a paste keeps its lines, and Escape cancels", async () => {
    const ui = openUiTest()
    const answer = open(ui)
    ui.terminal.input("\x1b[200~select 1\n  from a\x1b[201~")
    ui.press("tab", "enter")
    await ui.settle()
    assert.deepEqual(answer(), { sql: "select 1\n  from a", title: "" })
    const other = open(ui)
    ui.press("escape")
    await ui.settle()
    assert.equal(other(), null)
  })

  test("it scrolls with its cursor, and says what is wrong under it", () => {
    const ui = openUiTest()
    const value = Array.from({ length: 9 }, (_, index) => `line ${index + 1}`).join("\n")
    open(ui, [{ name: "sql", label: "SQL", kind: "lines", value, validate: () => "Not this." }])
    assert.match(ui.screen(), /line 9/)
    assert.doesNotMatch(ui.screen(), /line 3/)
    ui.press(...Array.from({ length: 8 }, () => "up"))
    assert.match(ui.screen(), /line 1 /)
    ui.update((state) => acceptDialog(state))
    assert.match(ui.screen(), /line 6[^\n]*\n[^\n]*Not this\./)
  })

  test("on the smallest screen, the field with the cursor is in view", () => {
    const ui = openUiTest({ columns: 60, rows: 16 })
    const others = ["A", "B", "C", "D", "E", "F"].map((label) => ({ name: label, label }))
    open(ui, [...fields, ...others])
    ui.terminal.type("select 1")
    assert.match(ui.screen(), /› SQL +select 1/)
    ui.press("shift+tab")
    assert.match(ui.screen(), /› F/)
    ui.press("tab")
    assert.match(ui.screen(), /› SQL +select 1/)
  })
})

describe("a password", () => {
  const secret = "s3cr漢t"

  async function openPassword() {
    const ui = openUiTest()
    const answer = ask(ui, () => prompt(ui.app, { title: "Password for shop", kind: "password" }))
    ui.terminal.type(secret)
    return { ui, answer }
  }

  test("is masked, edited like any text, and given whole", async () => {
    const { ui, answer } = await openPassword()
    assert.match(ui.screen(), /│ •••••• {2}/)
    assert.doesNotMatch(ui.screen(), /s3|漢/)
    const start = ui.terminal.find("••••••")
    assert.deepEqual(ui.terminal.frame.cursor, { x: (start?.x ?? 0) + 6, y: start?.y })
    ui.press("left", "left")
    ui.terminal.type("é")
    assert.match(ui.screen(), /│ ••••••• {2}/)
    assert.equal(ui.terminal.frame.cursor?.x, (start?.x ?? 0) + 5)
    ui.press("enter")
    await ui.settle()
    assert.equal(answer(), "s3cré漢t")
  })

  test("longer than its field, the cursor stays in it", async () => {
    const { ui } = await openPassword()
    ui.terminal.type("x".repeat(200))
    const { cursor } = ui.terminal.frame
    assert.ok(cursor)
    assert.equal(ui.terminal.cell(cursor.x - 1, cursor.y).text, "•")
    assert.equal(ui.terminal.cell(cursor.x + 2, cursor.y).text, "│")
    ui.press("home")
    assert.equal(ui.terminal.frame.cursor?.x, ui.terminal.find("•")?.x)
  })

  test("is secret for the agent server, in a prompt and in a form", async () => {
    for (const kind of ["prompt", "form"] as const) {
      const ui = openUiTest()
      const fields: FormField[] = [
        { name: "user", label: "User", value: "ada" },
        { name: "password", label: "Password", kind: "password" },
      ]
      if (kind === "form") {
        ask(ui, () => form(ui.app, { title: "Log in", fields }))
        ui.press("tab")
      } else {
        ask(ui, () => prompt(ui.app, { title: "Password", kind: "password" }))
      }
      ui.terminal.type(secret)
      const agent = createAgent(ui.terminal)
      const { components, screen } = agent.snapshot()
      const input = components.find(
        (entry) => entry.component === "input" && entry.label === "Password",
      )
      assert.ok(input, kind)
      assert.equal(input.state.value, "[redacted]")
      assert.doesNotMatch(screen.join("\n"), /•|s3|漢/)
      if (kind === "form") {
        const user = components.find(({ label }) => label === "User")
        assert.equal(user?.state.value, "ada")
      }
      const typed = agent.act({ steps: [{ ref: input.ref, action: "type", args: ["x9x9"] }] })
      assert.equal(typed.ok, true, typed.error)
      assert.doesNotMatch(JSON.stringify(typed), /x9x9|s3cr/)
    }
  })

  test("is not kept in the state once the dialog is closed", async () => {
    const { ui } = await openPassword()
    ui.press("enter")
    await ui.settle()
    assert.doesNotMatch(JSON.stringify(ui.app.state), /s3cr/)
  })
})

test("the keys can be remapped", async () => {
  const ui = openUiTest()
  ui.app.keymap.unbind("dialog.cancel")
  const answer = ask(ui, () => prompt(ui.app, { title: "Name" }))
  // Without a key of its own, Escape still closes a dialog.
  ui.press("escape")
  await ui.settle()
  assert.equal(answer(), null)
})

describe("over the SQL editor", () => {
  for (const [mode, keys, pending] of [
    ["insert", ["i", "a"], ""],
    ["visual", ["i", "1", "escape", "v"], ""],
    ["command", ["/", "a"], "/"],
    ["normal", ["d"], "d"],
  ] as const) {
    test(`a dialog takes every key, and ${mode} mode is there after it`, async () => {
      const ui = openUiTest()
      await ui.settle()
      ui.press("g", "5", ...keys)
      const { editor } = ui.app.state
      const lines = editor.vim.buffer.lines
      const before = ui.screen()
      const cursor = ui.terminal.frame.cursor
      const answer = ask(ui, () => prompt(ui.app, { title: "Name" }))
      assert.match(status(ui), /^INSERT/)
      ui.terminal.type("jd/x")
      assert.match(ui.screen(), /jd\/x/)
      ui.press("enter")
      await ui.settle()
      assert.equal(answer(), "jd/x")
      assert.deepEqual(editor.vim.buffer.lines, lines)
      assert.equal(editor.vim.pending, pending)
      assert.equal(ui.app.state.mode, mode)
      assert.equal(ui.screen(), before)
      assert.deepEqual(ui.terminal.frame.cursor, cursor)
    })
  }

  test("the cursor of the editor is not shown under a dialog without a field", async () => {
    const ui = openUiTest()
    ui.press("g", "5", "i")
    assert.notEqual(ui.terminal.frame.cursor, null)
    const answer = ask(ui, () => confirm(ui.app, { title: "Drop", message: "Drop it?" }))
    ui.terminal.settle()
    assert.equal(ui.terminal.frame.cursor, null)
    ui.press("y")
    await ui.settle()
    assert.equal(answer(), true)
    assert.notEqual(ui.terminal.frame.cursor, null)
  })
})

test("over the rows of a table, a dialog leaves the cursor of the grid where it was", async () => {
  const ui = openUiTest()
  await openSample(ui.app)
  await ui.settle()
  ui.press("j", "l")
  await ui.settle()
  const before = ui.screen()
  const answer = ask(ui, () => select(ui.app, { title: "Schema", options: schemas }))
  ui.press("j", "l")
  await ui.settle()
  assert.equal(answer(), "sales")
  assert.equal(ui.screen(), before)
})

describe("a form that is filled by a paste", () => {
  /** Takes `host/user`, and leaves any other text to the field. */
  const onPaste: FormOptions["onPaste"] = (text) => {
    const [host, user, ...rest] = text.split("/")
    if (host === undefined || user === undefined || rest.length > 0) {
      return null
    }
    const note: FormNote = { level: "warning", text: `Filled for ${user}.` }
    return { values: { host, sslmode: user }, note, focus: "name" }
  }
  const paste = (ui: UiTest, text: string) => ui.terminal.input(`\x1b[200~${text}\x1b[201~`)

  test("changes the fields it is given and goes to the one asked for", async () => {
    const ui = openUiTest()
    const answer = ask(ui, () => form(ui.app, { title: "New", fields: profileFields, onPaste }))
    ui.press("tab", "tab", "tab", "tab")
    paste(ui, "db.example.com/require")
    assert.match(ui.screen(), /Host +db\.example\.com/)
    assert.match(ui.screen(), /‹ require ›/)
    assert.match(ui.screen(), /Filled for require\./)
    assert.match(ui.screen(), /› Name/)
    ui.terminal.type("shop")
    assert.doesNotMatch(ui.screen(), /Filled for/)
    ui.press("tab", "backspace")
    ui.press("enter")
    await ui.settle()
    const values = answer()
    assert.ok(values !== "pending" && values !== null)
    assert.equal(values.name, "shop")
    // The cursor is at the end of what was pasted.
    assert.equal(values.host, "db.example.co")
    assert.equal(values.port, "5432")
  })

  test("leaves the other texts to the field with the cursor", async () => {
    const ui = openUiTest()
    const answer = ask(ui, () => form(ui.app, { title: "New", fields: profileFields, onPaste }))
    paste(ui, "a name")
    ui.press("enter")
    await ui.settle()
    const values = answer()
    assert.ok(values !== "pending" && values !== null)
    assert.equal(values.name, "a name")
  })
})

describe("the check of a form", () => {
  /** Opens a form whose check ends when the test says so. */
  function open(options: { columns?: number; rows?: number } = {}) {
    const ui = openUiTest(options)
    const calls: { host: string; signal: AbortSignal }[] = []
    let end = (_note: FormNote) => {}
    let fail = (_error: Error) => {}
    const answer = ask(ui, () =>
      form(ui.app, {
        title: "New",
        fields: profileFields,
        check: {
          label: "Trying",
          needs: ["host", "port"],
          run: (values, signal) => {
            calls.push({ host: values.host ?? "", signal })
            return new Promise<FormNote>((resolve, reject) => {
              end = resolve
              fail = reject
              signal.addEventListener("abort", () => reject(cancelledError()))
            })
          },
        },
      }),
    )
    const check = () => {
      ui.app.run(() => checkForm(ui.app))
      ui.terminal.settle()
    }
    const tick = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      ui.terminal.settle()
    }
    return {
      ui,
      answer,
      calls,
      check,
      tick,
      end: (note: FormNote) => end(note),
      fail: (error: Error) => fail(error),
    }
  }

  test("says below the fields what came of it, and the form stays open", async () => {
    const { ui, answer, calls, check, tick, end } = open()
    check()
    assert.match(ui.screen(), /│ Trying… +│/)
    end({ level: "success", text: "It works." })
    await tick()
    assert.match(ui.screen(), /│ It works\. +│/)
    assert.doesNotMatch(ui.screen(), /Trying/)
    // The name is empty, which the check does not need.
    assert.doesNotMatch(ui.screen(), /cannot be empty/)
    assert.deepEqual(
      calls.map(({ host }) => host),
      ["localhost"],
    )
    assert.equal(answer(), "pending")
  })

  test("an error is said there too, and not in a notification", async () => {
    const { ui, check, tick, fail } = open()
    check()
    fail(new Error("Nobody answers."))
    await tick()
    assert.match(ui.screen(), /│ Nobody answers\. +│/)
    assert.deepEqual(ui.app.state.notifications, [])
  })

  test("does not start while a field it needs is wrong", async () => {
    const { ui, calls, check, tick } = open()
    ui.press("tab", "tab", "x")
    check()
    await tick()
    assert.match(ui.screen(), /This must be a whole number\./)
    assert.deepEqual(calls, [])
    assert.deepEqual(ui.app.state.busy, [])
  })

  test("is all that Escape and Ctrl+c cancel while it runs", async () => {
    for (const key of ["escape", "ctrl+c"]) {
      const { ui, answer, calls, check, tick } = open()
      check()
      ui.press(key)
      await tick()
      assert.equal(calls.at(0)?.signal.aborted, true)
      assert.doesNotMatch(ui.screen(), /Trying/)
      assert.deepEqual(ui.app.state.busy, [])
      assert.equal(answer(), "pending")
      ui.press(key)
      await ui.settle()
      assert.equal(answer(), null)
    }
  })

  test("stops when a value changes, and what it says is then ignored", async () => {
    const { ui, calls, check, tick, end } = open()
    check()
    ui.press("tab", "x")
    assert.equal(calls.at(0)?.signal.aborted, true)
    end({ level: "success", text: "It works." })
    await tick()
    assert.doesNotMatch(ui.screen(), /It works|Trying/)
  })

  test("a second one replaces the first", async () => {
    const { ui, calls, check, tick, end } = open()
    check()
    check()
    await tick()
    assert.deepEqual(
      calls.map(({ signal }) => signal.aborted),
      [true, false],
    )
    end({ level: "success", text: "It works." })
    await tick()
    assert.match(ui.screen(), /It works\./)
  })

  test("stops when the form is accepted", async () => {
    const { ui, answer, calls, check } = open()
    ui.terminal.type("shop")
    check()
    ui.press("enter")
    await ui.settle()
    assert.equal(calls.at(0)?.signal.aborted, true)
    assert.notEqual(answer(), "pending")
  })

  test("the field with the cursor and a long result are both in view on the smallest screen", async () => {
    const { ui, check, tick, end } = open({ columns: 60, rows: 16 })
    check()
    end({ level: "error", text: "A long reason to read. ".repeat(40) })
    await tick()
    for (const label of ["Name", "Host", "Port", "Password", "SSL mode", "Read-only"]) {
      assert.match(ui.screen(), new RegExp(`› ${label}`))
      assert.match(ui.screen(), /A long reason to read\./)
      assert.match(ui.screen(), /…/)
      ui.press("tab")
    }
  })
})
