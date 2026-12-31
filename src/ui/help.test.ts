import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { themeNames } from "../core/index.ts"
import { focusPanel, toggleZoom } from "./actions.ts"
import { helpActions } from "./help.actions.ts"
import { helpGroups } from "./help.ts"
import { type Action, type Binding, type Context, createKeymap } from "./keymap/keymap.ts"
import type { ActionSet, CommandSet } from "./panel.ts"
import { themes } from "./theme.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/help.test.ts
const asText = { serializers: [(value: string) => value] }

/** That many actions of one context, with the keys `a`, `b`, `c` and so on. */
function someActions(context: Context, count: number): Action[] {
  return Array.from({ length: count }, (_, index): Action => {
    const keys = String.fromCharCode(97 + index)
    const id = `${context.slice(context.indexOf(":") + 1)}.${keys}`
    return { id, description: `do ${id}`, bindings: [{ context, keys }], run: () => {} }
  })
}

/**
 * Stands in for the actions of the app, so that a new one changes no test of this file: enough to
 * scroll on both screens, with those of the help itself.
 */
const fixedActions: readonly ActionSet[] = [
  ({ state }) => [
    {
      id: "panel.next",
      description: "go to the next panel",
      bindings: [
        { context: "global", keys: "tab" },
        { context: "global", keys: "ctrl+w w" },
      ],
      run: () => {},
    },
    {
      id: "panel.results",
      description: "go to Results",
      bindings: [{ context: "global", keys: "g6" }],
      run: () => focusPanel(state, "results"),
    },
    {
      id: "panel.zoom",
      description: "zoom the panel, or put the others back",
      bindings: [{ context: "global", keys: "+" }],
      run: () => toggleZoom(state),
    },
  ],
  // Without g, which starts a sequence.
  () => someActions("component:list", 6),
  () => someActions("component:editor", 26),
  () => someActions("component:grid", 16),
  helpActions,
]

/** The lines inside the box of the help. */
function helpLines(ui: UiTest): string[] {
  const at = ui.terminal.find("╭─ Keys ")
  assert.ok(at, "The help is not open")
  const lines: string[] = []
  for (const line of ui.terminal.screen().slice(at.y + 1)) {
    if (line.charAt(at.x) !== "│") {
      break
    }
    lines.push(line.slice(at.x + 1, line.indexOf("│", at.x + 1)).trim())
  }
  return lines
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("? opens the help over the panels, and Escape, ? or q closes it", async (t) => {
      const ui = openUiTest({ columns, rows, onlyActions: fixedActions })
      await ui.settle()
      const before = ui.screen()
      for (const close of ["escape", "?", "q"]) {
        ui.press("?")
        assert.notEqual(ui.screen(), before)
        ui.press(close)
        assert.equal(ui.screen(), before, close)
      }
      assert.equal(ui.stops(), 0)
      ui.press("?")
      t.assert.snapshot(ui.screen(), asText)
    })

    test("each registered action is in the help once", () => {
      const ui = openUiTest({ columns, rows })
      ui.press("?")
      const seen = helpLines(ui)
      // Line by line, so that nothing is missed between two pages.
      for (let last = ""; last !== ui.screen(); ) {
        last = ui.screen()
        ui.press("j")
        if (last !== ui.screen()) {
          seen.push(helpLines(ui).at(-1) ?? "")
        }
      }
      const actions = ui.app.keymap.actions()
      assert.ok(actions.length > 20)
      for (const { id, description } of actions) {
        const found = seen
          .map((line) => line.replace(/ \([a-z ]+ mode\)$/, ""))
          // An action without a key only has its description.
          .filter((line) => line === description || line.endsWith(`  ${description}`))
        assert.equal(found.length, 1, id)
      }
      assert.equal(seen.filter((line) => line === "Everywhere").length, 1)
      assert.equal(seen.filter((line) => line === "Help").length, 1)
    })
  })
}

test("the help scrolls when it does not fit, and stops at both ends", () => {
  const ui = openUiTest({ onlyActions: fixedActions })
  const total = () => Number(/ of (\d+) /.exec(ui.screen())?.[1])
  const first = () => Number(/ (\d+)-\d+ of /.exec(ui.screen())?.[1])
  ui.press("?")
  const visible = helpLines(ui).length
  const end = total() - visible + 1
  assert.ok(end > 5)
  for (const [keys, expected] of [
    ["k", 1],
    ["j", 2],
    ["3 j", 5],
    ["2 k", 3],
    ["up", 2],
    ["down", 3],
    ["G", end],
    ["j", end],
    ["k", end - 1],
    ["g g", 1],
    ["ctrl+d", Math.min(end, 1 + (visible >> 1))],
    ["ctrl+u", 1],
    ["pagedown", Math.min(end, 1 + (visible >> 1))],
    ["pageup", 1],
  ] as const) {
    ui.press(...keys.split(" "))
    assert.equal(first(), expected, keys)
  }
  ui.press("G", "escape", "?")
  assert.equal(first(), 1)
})

test("a resize keeps the help full, and scrolling goes on from what is shown", () => {
  const ui = openUiTest({ columns: 60, rows: 16, onlyActions: fixedActions })
  ui.press("?", "G")
  const last = helpLines(ui).at(-1)
  assert.match(last ?? "", /show everything again$/)
  ui.terminal.resize(80, 24)
  assert.equal(helpLines(ui).at(-1), last)
  const before = helpLines(ui)
  ui.press("k")
  assert.deepEqual(helpLines(ui).slice(1), before.slice(0, -1))
  ui.terminal.resize(160, 140)
  assert.doesNotMatch(ui.screen(), /\d+-\d+ of/)
  assert.equal(helpLines(ui)[0], "List")
})

test("the commands are after the keys that work everywhere, as they are typed", () => {
  const run = () => {}
  const commands: CommandSet = () => [
    { name: "q", aliases: ["quit"], description: "leave", run },
    { name: "theme", argument: "<name>", description: "change the colours", run },
  ]
  const ui = openUiTest({ onlyActions: fixedActions, onlyCommands: [commands] })
  ui.press("g", "6", "?")
  const lines = helpLines(ui)
  const at = lines.indexOf("Commands")
  assert.ok(at > lines.indexOf("Everywhere"))
  assert.match(lines[at + 1] ?? "", /^:q or :quit +leave$/)
  assert.match(lines[at + 2] ?? "", /^:theme <name> +change the colours$/)
  assert.deepEqual(lines.slice(at + 3, at + 5), ["", "List"])
})

test("nothing behind the help takes keys", () => {
  const ui = openUiTest()
  ui.press("?", "tab", "g", "6", "+", "]", "ctrl+l")
  assert.equal(ui.app.state.focus, "profiles")
  assert.equal(ui.app.state.tab, "results")
  assert.equal(ui.app.state.zoomed, false)
  assert.notEqual(ui.app.state.help, null)
})

for (const name of themeNames) {
  test(`in the ${name} theme, the help is drawn on its own surface, inside a border`, () => {
    const theme = themes[name]
    const ui = openUiTest({ theme: name, onlyActions: fixedActions })
    // The Results panel has no keys of its own, so the keys of everywhere come first.
    ui.press("g", "6", "?")
    const at = ui.terminal.find("╭─ Keys ")
    assert.ok(at)
    const { x: left, y: top }: { x: number; y: number } = at
    const right = (ui.terminal.screen()[top] ?? "").indexOf("╮", left)
    const bottom = top + helpLines(ui).length + 1
    assert.ok(right > left + 60 && bottom > top + 10)
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const cell = ui.terminal.cell(x, y)
        const where = `${x},${y}: ${JSON.stringify(cell)}`
        assert.equal(cell.bg, theme.overlay, where)
        assert.ok(cell.fg !== cell.bg || cell.fg === "default", where)
        if (/[╭╮╰╯│─]/.test(cell.text)) {
          assert.equal(cell.fg, theme.focus, where)
        }
      }
    }
    const keys = ui.terminal.find("Tab or Ctrl+w w")
    assert.ok(keys)
    assert.equal(ui.terminal.cell(keys.x, keys.y).fg, theme.focus)
    const description = ui.terminal.find("go to the next panel")
    assert.ok(description)
    assert.equal(ui.terminal.cell(description.x, description.y).fg, theme.text)
  })
}

test("the keys of an action are listed as in a sentence", () => {
  const ui = openUiTest()
  const { keymap } = ui.app
  const keys = (id: string) =>
    helpGroups(keymap, { component: "confirm" })
      .flatMap((group) => group.entries)
      .find((entry) => entry.action === id)?.keys
  assert.equal(keys("confirm.yes"), "y")
  assert.equal(keys("dialog.cancel"), "Esc or Ctrl+c")
  assert.equal(keys("confirm.previous"), "Shift+Tab, h or Left")
})

test("the actions of the focused panel come first, with the keys in force", () => {
  const ui = openUiTest({ onlyActions: fixedActions })
  const { keymap } = ui.app
  keymap.register({
    id: "results.refresh",
    description: "run the statement again",
    bindings: [{ context: "panel:results", keys: "R" }],
    run: () => {},
  })
  keymap.unbind("panel.zoom")
  keymap.bind("panel.zoom", { context: "global", keys: "Z" })
  ui.press("?", "G")
  assert.match(helpLines(ui).at(-1) ?? "", /^R +run the statement again$/)
  ui.press("escape", "g", "6", "?")
  const lines = helpLines(ui)
  assert.equal(lines[0], "Results")
  assert.match(lines[1] ?? "", /^R +run the statement again$/)
  assert.deepEqual(lines.slice(2, 4), ["", "Everywhere"])
  ui.terminal.resize(160, 50)
  assert.ok(helpLines(ui).some((line) => /^Z +zoom/.test(line)))
})

describe("helpGroups", () => {
  function keymapOf(...actions: readonly (readonly [id: string, ...bindings: Binding[]])[]) {
    const keymap = createKeymap()
    for (const [id, ...bindings] of actions) {
      keymap.register({ id, description: `do ${id}`, bindings, run: () => {} })
    }
    return keymap
  }

  test("the contexts of the focus come first, from the innermost out", () => {
    const keymap = keymapOf(
      ["quit", { context: "global", keys: "q" }],
      ["apply", { context: "panel:changes", keys: "a" }],
      ["edit", { context: "component:grid", keys: "i" }],
      ["refresh", { context: "panel:results", keys: "R" }],
    )
    const titles = (panel: string, component?: string) =>
      helpGroups(keymap, component === undefined ? { panel } : { panel, component }).map(
        (group) => group.title,
      )
    assert.deepEqual(titles("results", "grid"), ["Grid", "Results", "Everywhere", "Changes"])
    assert.deepEqual(titles("queries"), ["Everywhere", "Changes", "Grid", "Results"])
  })

  test("an action bound in several contexts is only in the first one, with its keys there", () => {
    const keymap = keymapOf([
      "undo",
      { context: "panel:changes", keys: "u" },
      { context: "component:grid", keys: "U" },
      { context: "component:grid", keys: "ctrl+z" },
    ])
    assert.deepEqual(helpGroups(keymap, { panel: "results", component: "grid" }), [
      {
        title: "Grid",
        entries: [
          {
            action: "undo",
            keys: "U or Ctrl+z",
            description: "do undo",
            searched: "undo\ndo undo",
            names: ["u", "u", "ctrl+z", "ctrl+z"],
          },
        ],
      },
    ])
  })

  test("those that work everywhere and have a group are right after the others", () => {
    const keymap = createKeymap()
    for (const [id, context, keys, group] of [
      ["panel.widen", "global", ">", "Layout"],
      ["app.quit", "global", "q", undefined],
      ["panel.hide", "global", "c", "Layout"],
      ["list.down", "component:list", "j", undefined],
    ] as const) {
      const bindings = [{ context, keys }]
      keymap.register({ id, description: `do ${id}`, group, bindings, run: () => {} })
    }
    assert.deepEqual(
      helpGroups(keymap, {}).map(({ title, entries }) => [title, entries.map((one) => one.action)]),
      [
        ["Everywhere", ["app.quit"]],
        ["Layout", ["panel.widen", "panel.hide"]],
        ["List", ["list.down"]],
      ],
    )
  })

  test("an action without keys is still listed", () => {
    const keymap = keymapOf(["quit", { context: "global", keys: "q" }])
    keymap.unbind("quit")
    assert.deepEqual(helpGroups(keymap, {}), [
      {
        title: "Without keys",
        entries: [
          {
            action: "quit",
            keys: "",
            description: "do quit",
            searched: "quit\ndo quit",
            names: [],
          },
        ],
      },
    ])
  })

  test("keys that do not work in normal mode say in which mode they do", () => {
    const keymap = keymapOf(
      ["search", { context: "component:search", keys: "enter", modes: ["command"] }],
      ["complete", { context: "component:editor", keys: "tab", modes: ["insert"] }],
      ["indent", { context: "component:editor", keys: ">", modes: ["normal", "visual"] }],
    )
    const [group] = helpGroups(keymap, { panel: "sql", component: "editor" })
    assert.deepEqual(
      group?.entries.map((entry) => entry.description),
      ["do complete (insert mode)", "do indent"],
    )
    // Everything in a search works in the same mode, so there is nothing to tell apart.
    assert.equal(
      helpGroups(keymap, { component: "search" })[0]?.entries[0]?.description,
      "do search",
    )
  })
})
