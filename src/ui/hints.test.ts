import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { widthOf } from "tui"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { helpActions } from "./help.actions.ts"
import { hintLine } from "./hints.ts"
import { type Binding, createKeymap, type Hint } from "./keymap/keymap.ts"
import { listActions } from "./list.actions.ts"
import { shellActions } from "./shell.actions.ts"

/** Those of the shell only: the panels have actions of their own, more with each feature. */
const onlyActions = [shellActions, listActions, helpActions]

function hints(ui: UiTest): string {
  return ui.terminal.screen().at(-1)?.trim() ?? ""
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`the hints follow the focused panel at ${columns}x${rows}`, () => {
    const ui = openUiTest({ columns, rows, onlyActions })
    const everywhere = "Tab next panel · + zoom · q quit · ? help"
    assert.match(hints(ui), /^Enter open · \/ search · /)
    ui.app.keymap.register({
      id: "queries.run",
      description: "run the query",
      hint: { label: "run query" },
      bindings: [{ context: "panel:queries", keys: "x" }],
      run: () => {},
    })
    assert.doesNotMatch(hints(ui), /run query/)
    ui.press("g", "4")
    assert.match(hints(ui), / · x run query · /)
    ui.press("g", "6")
    assert.equal(hints(ui), `[ ] tabs · ${everywhere}`)
    ui.press("?")
    assert.equal(hints(ui), "j k scroll · / search · Esc close")
    ui.press("escape")
    assert.equal(hints(ui), `[ ] tabs · ${everywhere}`)
  })
}

test("at 80 columns, hints are left out whole and the help stays", () => {
  const ui = openUiTest({ onlyActions })
  for (const [index, key] of ["a", "b", "c", "d", "e", "f"].entries()) {
    ui.app.keymap.register({
      id: `queries.${key}`,
      description: key,
      hint: { label: `do thing ${index + 1}` },
      bindings: [{ context: "panel:queries", keys: key }],
      run: () => {},
    })
  }
  ui.press("g", "4")
  assert.match(hints(ui), /(^| · )a do thing 1( · [b-e] do thing [2-5])* · \? help$/)
  ui.terminal.resize(160, 50)
  assert.match(hints(ui), /f do thing 6 · Tab next panel · \+ zoom · q quit · \? help$/)
})

describe("hintLine", () => {
  const keymapOf = (...actions: readonly (readonly [string, Hint | undefined, Binding[]])[]) => {
    const keymap = createKeymap()
    for (const [id, hint, bindings] of actions) {
      const action = { id, description: id, bindings, run: () => {} }
      keymap.register(hint === undefined ? action : { ...action, hint })
    }
    return keymap
  }
  const global = (keys: string): Binding => ({ context: "global", keys })

  test("an action has one hint with its first keys, and none without a label", () => {
    const keymap = keymapOf(
      ["open", { label: "open" }, [global("enter"), global("l")]],
      ["secret", undefined, [global("z")]],
    )
    assert.equal(hintLine(keymap, "normal", {}, 80), "Enter open")
  })

  test("the keys in force are shown, not the default ones", () => {
    const keymap = keymapOf(["drop", { label: "drop" }, [global("dd")]])
    keymap.unbind("drop")
    assert.equal(hintLine(keymap, "normal", {}, 80), "")
    keymap.bind("drop", global("x"))
    assert.equal(hintLine(keymap, "normal", {}, 80), "x drop")
  })

  test("a hint whose keys an inner context takes is not shown", () => {
    const keymap = keymapOf(
      ["quit", { label: "quit" }, [global("q")]],
      ["record", { label: "record" }, [{ context: "component:grid", keys: "q" }]],
    )
    assert.equal(hintLine(keymap, "normal", { panel: "results" }, 80), "q quit")
    const inGrid = { panel: "results", component: "grid" }
    assert.equal(hintLine(keymap, "normal", inGrid, 80), "q record")
  })

  test("a hint is only shown when it is of use", () => {
    let failed = false
    const keymap = keymapOf(["dismiss", { label: "dismiss", when: () => failed }, [global("x")]])
    assert.equal(hintLine(keymap, "normal", {}, 80), "")
    failed = true
    assert.equal(hintLine(keymap, "normal", {}, 80), "x dismiss")
  })

  test("only the keys of the mode are shown", () => {
    const keymap = keymapOf(
      ["quit", { label: "quit" }, [global("q")]],
      [
        "leave",
        { label: "normal mode" },
        [{ context: "global", keys: "escape", modes: ["insert"] }],
      ],
    )
    assert.equal(hintLine(keymap, "insert", {}, 80), "Esc normal mode")
  })

  test("short labels are used, and shared, only when there is no room for the others", () => {
    const keymap = keymapOf(
      ["snippet", { label: "new" }, [global("n")]],
      ["drop", { label: "drop" }, [global("x")]],
      ["report", { label: "new report", short: "new" }, [global("R")]],
    )
    const whole = "n new · x drop · R new report"
    assert.equal(hintLine(keymap, "normal", {}, whole.length), whole)
    assert.equal(hintLine(keymap, "normal", {}, whole.length - 1), "n R new · x drop")
    assert.equal(hintLine(keymap, "normal", {}, 7), "n R new")
  })

  test("the line fits in any width that has room for the pinned hints", () => {
    const keymap = keymapOf(
      ["help", { label: "help", pinned: true }, [global("?")]],
      ["one", { label: "漢字" }, [global("a")]],
      ["two", { label: "two" }, [global("b")]],
    )
    const whole = "a 漢字 · b two · ? help"
    assert.equal(hintLine(keymap, "normal", {}, widthOf(whole)), whole)
    assert.equal(hintLine(keymap, "normal", {}, widthOf(whole) - 1), "a 漢字 · ? help")
    assert.equal(hintLine(keymap, "normal", {}, 14), "? help")
  })
})
