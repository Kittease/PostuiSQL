import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createTestApp } from "tui"
import { defaultSettings, themeNames, withThemeName } from "../../core/index.ts"
import { put } from "../draw.ts"
import { modeOf } from "../focus.ts"
import { createKeymap } from "../keymap/keymap.ts"
import { typedText } from "../keymap/keys.ts"
import { actionsOnList, typeSearch } from "../list.actions.ts"
import { createState } from "../state.ts"
import { cursorTheme, themes } from "../theme.ts"
import {
  createList,
  currentItem,
  goToId,
  goToLine,
  type ListItem,
  scrollList,
  setItems,
} from "./list.ts"
import { drawLabel, drawList, putLabel, type RowArea } from "./list-view.ts"

interface Options {
  columns?: number
  rows?: number
  folded?: readonly string[]
  theme?: (typeof themeNames)[number]
  drawRow?: (row: RowArea) => void
}

/** A list alone on the screen, with the keys the app gives it. */
function openList(items: readonly ListItem[], options: Options = {}) {
  const { columns = 24, rows = 6, folded = [], theme = "dark", drawRow = drawLabel } = options
  const state = createState(withThemeName(defaultSettings, theme))
  const list = createList(folded)
  setItems(list, items)
  const keymap = createKeymap()
  const opened: string[] = []
  const target = { list: () => list, open: (item: ListItem) => opened.push(item.id) }
  for (const action of actionsOnList(state, target)) {
    keymap.register(action)
  }
  const look = { focused: true, empty: "Nothing here", drawRow }
  const terminal = createTestApp({
    columns,
    rows,
    view: (frame) => {
      frame.cursor = null
      drawList({ frame, theme: state.theme, rect: frame.rect }, list, look)
    },
    keys: (key) => {
      const component = state.searching === null ? "list" : "search"
      const { type } = keymap.handle(key, modeOf(state, []), { component, modal: true })
      if (type === "passthrough") {
        typeSearch(state, typedText(key))
      }
      return true
    },
  })
  const redraw = () => {
    terminal.frame.redraw()
    terminal.settle()
  }
  return {
    list,
    state,
    terminal,
    opened,
    look,
    redraw,
    /** Presses keys separated by spaces. */
    press: (keys: string) => {
      for (const key of keys.split(" ")) {
        terminal.press(key)
      }
    },
    type: (text: string) => terminal.type(text),
    screen: () => terminal.screen().join("\n").trimEnd(),
    current: () => currentItem(list)?.label ?? null,
    /** The row of the screen painted as the cursor, or -1. */
    cursorRow: () =>
      terminal.screen().findIndex((_, y) => {
        // The last column, because a match can be highlighted in the first one.
        const { bg } = terminal.cell(terminal.frame.rect.columns - 1, y)
        return bg === state.theme.cursor
      }),
  }
}

type OpenedList = ReturnType<typeof openList>

function item(label: string, depth = 0): ListItem {
  return { id: label, label, kind: "item", depth }
}

function branch(label: string, depth = 0): ListItem {
  return { id: label, label, kind: "branch", depth }
}

function header(label: string, depth = 0): ListItem {
  return { id: `header ${label}`, label, kind: "header", depth }
}

function numbered(count: number): ListItem[] {
  return Array.from({ length: count }, (_, index) => item(`item ${index + 1}`))
}

/** Presses keys one group at a time, and checks the item under the cursor after each. */
function walk(ui: OpenedList, steps: readonly (readonly [keys: string, label: string])[]): void {
  for (const [index, [keys, label]] of steps.entries()) {
    ui.press(keys)
    assert.equal(ui.current(), label, `step ${index + 1}: ${keys}`)
    assert.ok(ui.cursorRow() >= 0, `the cursor is out of view after step ${index + 1}: ${keys}`)
  }
}

const tree = [
  branch("audit"),
  item("events", 1),
  branch("public"),
  branch("sales", 1),
  item("orders", 2),
  item("order_items", 2),
  item("users", 1),
  item("notes"),
]

describe("moving", () => {
  test("j, k, gg, G and the arrows, with counts, stop at the ends", () => {
    walk(openList(numbered(30)), [
      ["k", "item 1"],
      ["j", "item 2"],
      ["5 j", "item 7"],
      ["down", "item 8"],
      ["3 k", "item 5"],
      ["up", "item 4"],
      ["G", "item 30"],
      ["j", "item 30"],
      ["1 2 G", "item 12"],
      ["g g", "item 1"],
      ["7 g g", "item 7"],
      ["9 9 9 G", "item 30"],
      ["9 9 9 k", "item 1"],
    ])
  })

  test("Ctrl+d and Ctrl+u move by half of the rows in view, and scroll as much", () => {
    const ui = openList(numbered(30), { rows: 10 })
    walk(ui, [
      ["ctrl+d", "item 6"],
      ["ctrl+d", "item 11"],
    ])
    assert.equal(ui.cursorRow(), 0)
    walk(ui, [
      ["2 ctrl+d", "item 21"],
      ["pagedown", "item 26"],
      ["ctrl+d", "item 30"],
      ["ctrl+u", "item 25"],
      ["pageup", "item 20"],
      ["9 ctrl+u", "item 1"],
    ])
    assert.equal(ui.cursorRow(), 0)
  })

  test("the view only scrolls when the cursor would leave it", () => {
    const ui = openList(numbered(30), { rows: 5 })
    ui.press("4 j")
    assert.match(ui.screen(), /^item 1\n/)
    ui.press("j")
    assert.match(ui.screen(), /^item 2\n[\s\S]*item 6$/)
    ui.press("4 k")
    assert.match(ui.screen(), /^item 2\n/)
    ui.press("k")
    assert.match(ui.screen(), /^item 1\n/)
  })

  test("an empty list takes every key and says that it is empty", () => {
    const ui = openList([])
    for (const keys of ["j", "k", "G", "g g", "ctrl+d", "ctrl+u", "h", "l", "enter", "n"]) {
      ui.press(keys)
      assert.equal(ui.current(), null, keys)
    }
    ui.press("/")
    ui.type("a")
    assert.match(ui.screen(), /^Nothing here\n[\s\S]*\/a +no match$/)
    ui.press("escape")
    assert.equal(ui.screen(), "Nothing here")
    assert.deepEqual(ui.opened, [])
  })
})

test("a list of 100,000 items draws only the rows in view", () => {
  const drawn: number[] = []
  const rows = 20
  const open = (count: number) =>
    openList(numbered(count), {
      rows,
      drawRow: (row) => {
        drawn.push(row.index)
        drawLabel(row)
      },
    })
  const ui = open(100_000)
  assert.equal(drawn.length, rows)
  for (const keys of ["j", "ctrl+d", "5 0 0 0 0 G", "ctrl+u", "G", "g g"]) {
    drawn.length = 0
    ui.press(keys)
    // Each key draws a frame here, also those that only start a count or a sequence.
    assert.equal(drawn.length, rows * keys.split(" ").length, keys)
    const last = drawn.slice(-rows)
    assert.ok(last.includes(ui.list.cursor), keys)
    assert.equal((last.at(-1) ?? 0) - (last[0] ?? 0), rows - 1, keys)
  }
})

test("a frame reads no item outside the view", () => {
  const items = numbered(100_000)
  const ui = openList(items, { rows: 20 })
  ui.press("5 0 0 0 0 G")
  let reads = 0
  ui.list.items = new Proxy(items, {
    get: (all, key) => {
      reads += typeof key === "string" && /^\d+$/.test(key) ? 1 : 0
      return Reflect.get(all, key)
    },
  })
  ui.redraw()
  assert.ok(reads >= 20 && reads <= 50, `${reads} items were read`)
})

describe("resizing", () => {
  test("the cursor stays in view, wherever it is in the list", () => {
    for (const keys of ["g g", "1 5 G", "G"]) {
      const ui = openList(numbered(30), { rows: 20 })
      ui.press(keys)
      const label = ui.current()
      for (const rows of [3, 12, 1, 30, 2, 50]) {
        ui.terminal.resize(24, rows)
        assert.equal(ui.current(), label)
        const row = ui.cursorRow()
        assert.ok(row >= 0, `${keys}, ${rows} rows`)
        assert.equal(ui.terminal.screen()[row], label)
      }
      // There is room for everything, so nothing is left above the first row.
      assert.match(ui.screen(), /^item 1\n[\s\S]*item 30$/)
    }
  })

  test("a narrow list cuts its labels", () => {
    const ui = openList(tree, { rows: 10 })
    for (const columns of [8, 4, 1]) {
      ui.terminal.resize(columns, 10)
      assert.ok(ui.terminal.screen().every((line) => line.length <= columns))
    }
    ui.terminal.resize(8, 10)
    assert.match(ui.screen(), /\n {4}ord…\n/)
  })
})

describe("folding", () => {
  test("a tree shows its levels, and which branches are folded", () => {
    const ui = openList(tree, { rows: 10, folded: ["audit"] })
    assert.equal(
      ui.screen(),
      [
        "▸ audit",
        "▾ public",
        "  ▾ sales",
        "    orders",
        "    order_items",
        "  users",
        "notes",
      ].join("\n"),
    )
  })

  test("h folds the branch, or the one around, and the cursor is on a visible row", () => {
    const ui = openList(tree, { rows: 10 })
    walk(ui, [
      ["5 G", "orders"],
      ["h", "sales"],
      ["h", "public"],
    ])
    assert.equal(ui.screen(), "▾ audit\n  events\n▸ public\nnotes")
    walk(ui, [
      ["h", "public"],
      ["j", "notes"],
      ["h", "notes"],
    ])
  })

  test("from every item, folding keeps the cursor on a visible row", () => {
    for (const rows of [1, 3, 10]) {
      for (let number = 1; number <= tree.length; number++) {
        const ui = openList(tree, { rows })
        ui.press(`${number} G`)
        for (let times = 0; times < 4; times++) {
          ui.press("h")
          assert.ok(ui.cursorRow() >= 0, `item ${number}, ${rows} rows`)
          assert.ok(ui.terminal.screen()[ui.cursorRow()]?.includes(ui.current() ?? "nothing"))
        }
      }
    }
  })

  test("l unfolds and never folds, Enter does both, and a fold inside is remembered", () => {
    const ui = openList(tree, { rows: 10 })
    walk(ui, [
      ["4 G", "sales"],
      ["enter", "sales"],
      ["left", "public"],
      ["left", "public"],
    ])
    assert.doesNotMatch(ui.screen(), /sales/)
    ui.press("l")
    assert.match(ui.screen(), /▾ public\n {2}▸ sales\n {2}users/)
    ui.press("l")
    assert.match(ui.screen(), /▾ public/)
    ui.press("enter")
    assert.match(ui.screen(), /▸ public\nnotes/)
    ui.press("right")
    assert.match(ui.screen(), /▾ public/)
    assert.deepEqual(ui.opened, [])
  })
})

test("Enter and l open the item under the cursor", () => {
  const ui = openList(tree)
  ui.press("j")
  ui.press("enter")
  ui.press("G")
  ui.press("l")
  assert.deepEqual(ui.opened, ["events", "notes"])
})

describe("headers", () => {
  const sections = [
    header("repository"),
    item("a"),
    item("b"),
    header("user"),
    header("nothing here"),
    item("c"),
    header("end"),
  ]

  test("the cursor skips them, and numbers do not count them", () => {
    const ui = openList(sections, { rows: 10 })
    assert.equal(ui.current(), "a")
    walk(ui, [
      ["k", "a"],
      ["2 j", "c"],
      ["j", "c"],
      ["k", "b"],
      ["3 G", "c"],
      ["g g", "a"],
      ["G", "c"],
      ["ctrl+d", "c"],
      ["ctrl+u", "a"],
    ])
    const { muted, cursor } = themes.dark
    const title = ui.terminal.cell(0, 0)
    assert.deepEqual([title.text, title.fg, title.italic], ["r", muted, true])
    assert.notEqual(title.bg, cursor)
  })

  test("those just above the cursor come into view with it", () => {
    const ui = openList(sections, { rows: 3 })
    ui.press("G")
    ui.press("g g")
    assert.match(ui.screen(), /^repository\na\nb$/)
    ui.terminal.resize(24, 1)
    assert.equal(ui.screen(), "a")
  })

  test("a list with only headers has no cursor", () => {
    const ui = openList([header("repository"), header("user")])
    for (const keys of ["j", "G", "g g", "ctrl+d", "ctrl+u", "h", "enter"]) {
      ui.press(keys)
      assert.equal(ui.current(), null, keys)
    }
    assert.equal(ui.screen(), "repository\nuser")
  })
})

describe("searching", () => {
  test("the cursor goes to the first match while typing, from where the search started", () => {
    const ui = openList(tree, { rows: 10 })
    ui.press("3 G")
    ui.press("/")
    assert.equal(modeOf(ui.state, []), "command")
    for (const [text, label] of [
      ["o", "orders"],
      ["r", "orders"],
      ["d", "orders"],
      ["e", "orders"],
      ["r", "orders"],
      ["_", "order_items"],
    ] as const) {
      ui.type(text)
      assert.equal(ui.current(), label, text)
    }
    assert.match(ui.screen(), /\n\/order_$/)
    assert.deepEqual(ui.terminal.frame.cursor, { x: 7, y: 9 })
    ui.press("backspace")
    assert.equal(ui.current(), "orders")
    ui.press("enter")
    assert.equal(modeOf(ui.state, []), "normal")
    assert.equal(ui.terminal.frame.cursor, null)
    assert.doesNotMatch(ui.screen(), /\//)
    walk(ui, [["j", "order_items"]])
  })

  test("n and N go around both ends, with counts", () => {
    const ui = openList(["ab", "x", "abc", "y", "ab c", "z"].map((label) => item(label)))
    ui.press("4 G")
    ui.press("/")
    ui.type("ab")
    ui.press("enter")
    walk(ui, [
      ["n", "ab"],
      ["n", "abc"],
      ["2 n", "ab"],
      ["N", "ab c"],
      ["N", "abc"],
      ["4 N", "ab"],
      ["7 n", "abc"],
      ["j", "y"],
      ["N", "abc"],
      ["G", "z"],
      ["n", "ab"],
    ])
  })

  test("typing goes around the end of the list too", () => {
    const ui = openList(tree, { rows: 10 })
    ui.press("G")
    ui.press("/")
    ui.type("ev")
    assert.equal(ui.current(), "events")
  })

  test("no match is reported, while typing and after", () => {
    const ui = openList(tree, { rows: 10 })
    ui.press("7 G")
    ui.press("/")
    ui.type("ordx")
    assert.match(ui.screen(), /\n\/ordx +no match$/)
    assert.equal(ui.current(), "users")
    ui.press("backspace")
    assert.doesNotMatch(ui.screen(), /no match/)
    assert.equal(ui.current(), "orders")
    ui.type("x")
    ui.press("enter")
    const shown = () => ui.state.notifications.map(({ message, level }) => ({ message, level }))
    const notification = { message: 'Nothing in this list matches "ordx".', level: "warning" }
    assert.deepEqual(shown(), [notification])
    assert.equal(ui.current(), "users")
    for (const keys of ["n", "N"]) {
      ui.state.notifications = []
      ui.press(keys)
      assert.deepEqual(shown(), [notification], keys)
      assert.equal(ui.current(), "users")
    }
  })

  test("n without a search says so", () => {
    const ui = openList(tree)
    ui.press("n")
    assert.match(ui.state.notifications.at(0)?.message ?? "", /^There is no search to repeat/)
  })

  test("a match in a folded branch unfolds what hides it, and only that", () => {
    const ui = openList(tree, { rows: 10, folded: ["audit", "public", "sales"] })
    ui.press("/")
    ui.type("e")
    assert.match(ui.screen(), /^▾ audit\n {2}events\n▸ public/)
    ui.press("backspace")
    ui.type("orders")
    assert.match(ui.screen(), /^▸ audit\n▾ public\n {2}▾ sales\n {4}orders/)
    ui.press("escape")
    assert.equal(ui.screen(), "▸ audit\n▸ public\nnotes")
    ui.press("/")
    ui.type("events")
    ui.press("enter")
    assert.equal(ui.current(), "events")
    ui.press("h")
    ui.press("n")
    assert.equal(ui.current(), "events")
    assert.ok(ui.cursorRow() >= 0)
  })

  test("Escape goes back to the cursor, the view and no search", () => {
    const ui = openList(numbered(30), { rows: 5 })
    ui.press("1 2 G")
    ui.press("k")
    const before = ui.screen()
    ui.press("/")
    ui.type("item 29")
    assert.equal(ui.current(), "item 29")
    ui.press("escape")
    assert.equal(ui.current(), "item 11")
    assert.equal(ui.screen(), before)
    assert.equal(modeOf(ui.state, []), "normal")
    assert.equal(ui.list.search.pattern, "")
  })

  test("the text is edited by character, by word and whole, and left when empty", () => {
    const ui = openList(tree)
    const pattern = () => ui.list.search.pattern
    ui.press("/")
    ui.type("one twé")
    ui.press("backspace")
    assert.equal(pattern(), "one tw")
    ui.press("ctrl+w")
    assert.equal(pattern(), "one ")
    ui.type("5j/?")
    assert.equal(pattern(), "one 5j/?")
    ui.press("ctrl+u")
    assert.equal(pattern(), "")
    ui.terminal.input("\x1b[200~order\nitems\x1b[201~")
    assert.equal(pattern(), "order items")
    ui.press("ctrl+u")
    assert.notEqual(ui.state.searching, null)
    ui.press("backspace")
    assert.equal(ui.state.searching, null)
    assert.equal(modeOf(ui.state, []), "normal")
  })

  test("keys that arrive together are all taken", () => {
    const ui = openList(tree, { rows: 10 })
    ui.terminal.input("/users\rk")
    assert.equal(ui.current(), "order_items")
  })

  test("the case only matters when the pattern has a capital", () => {
    const ui = openList([item("x"), item("orders"), item("Orders")])
    ui.press("/")
    ui.type("ord")
    assert.equal(ui.current(), "orders")
    ui.press("ctrl+u")
    ui.type("Ord")
    assert.equal(ui.current(), "Orders")
  })

  test("headers are not searched", () => {
    const ui = openList([header("orders"), item("x"), item("orders")])
    ui.press("/")
    ui.type("ord")
    assert.equal(ui.list.cursor, 2)
  })

  test("a long pattern shows its end, and the cursor stays in the list", () => {
    const ui = openList(tree, { columns: 16 })
    ui.press("/")
    ui.type("a very long pattern")
    assert.match(ui.screen(), /\n\/ttern {2}no match$/)
    assert.equal(ui.terminal.frame.cursor?.x, 6)
  })

  for (const name of themeNames) {
    test(`matches are highlighted in the ${name} theme, on the cursor too`, () => {
      const theme = themes[name]
      const ui = openList([item("a 漢字 b"), item("字"), item("c")], { theme: name })
      ui.press("/")
      ui.type("字")
      const colors = (x: number, y: number) => {
        const { fg, bg } = ui.terminal.cell(x, y)
        return [fg, bg]
      }
      const match = [theme.onAccent, theme.match]
      assert.deepEqual(colors(0, 0), [theme.onCursor, theme.cursor])
      assert.deepEqual(colors(2, 0), [theme.onCursor, theme.cursor])
      assert.deepEqual(colors(4, 0), match)
      assert.deepEqual(colors(6, 0), [theme.onCursor, theme.cursor])
      assert.deepEqual(colors(0, 1), match)
      assert.deepEqual(colors(0, 2), [theme.text, theme.background])
      ui.press("enter")
      assert.deepEqual(colors(4, 0), match)
      ui.press("/")
      ui.press("escape")
      assert.deepEqual(colors(4, 0), [theme.onCursor, theme.cursor])
    })
  }
})

describe("new items", () => {
  test("the cursor follows its item, and the folds stay", () => {
    const ui = openList(tree, { rows: 10 })
    ui.press("h")
    ui.press("G")
    ui.press("k")
    assert.equal(ui.current(), "users")
    setItems(ui.list, [branch("archive"), ...tree])
    ui.redraw()
    assert.equal(ui.current(), "users")
    assert.match(ui.screen(), /^▾ archive\n▸ audit\n▾ public/)
  })

  test("when its item is gone, the cursor stays on the same row, or on the last one", () => {
    const ui = openList(numbered(5))
    ui.press("3 G")
    setItems(
      ui.list,
      numbered(5).filter(({ label }) => label !== "item 3"),
    )
    assert.equal(ui.current(), "item 4")
    setItems(ui.list, numbered(1))
    assert.equal(ui.current(), "item 1")
    setItems(ui.list, [])
    assert.equal(ui.current(), null)
    setItems(ui.list, numbered(3))
    assert.equal(ui.current(), "item 1")
  })

  test("a search being typed looks in them", () => {
    const ui = openList(numbered(5))
    ui.press("/")
    ui.type("item 9")
    assert.match(ui.screen(), /no match$/)
    setItems(ui.list, numbered(9))
    ui.redraw()
    assert.equal(ui.current(), "item 9")
    assert.doesNotMatch(ui.screen(), /no match/)
  })
})

test("a custom row draws what it wants in the colours of its background", () => {
  const drawRow = (row: RowArea) => {
    const { theme, rect } = row
    put(row, 0, 0, "+", { fg: theme.added })
    putLabel(row, 2, rect.columns - 6, { fg: theme.muted })
    put(row, rect.columns - 3, 0, String(row.index).padStart(3), { fg: theme.muted })
  }
  for (const name of themeNames) {
    const theme = themes[name]
    const ui = openList([item("one"), item("two")], { columns: 12, theme: name, drawRow })
    assert.equal(ui.screen(), "+ one      0\n+ two      1")
    const look = (x: number, y: number) => {
      const { fg, bg } = ui.terminal.cell(x, y)
      return { fg, bg }
    }
    assert.deepEqual(look(0, 0), { fg: cursorTheme(theme).added, bg: theme.cursor })
    assert.deepEqual(look(2, 0), { fg: theme.onCursor, bg: theme.cursor })
    assert.deepEqual(look(7, 0), { fg: theme.onCursor, bg: theme.cursor })
    assert.deepEqual(look(2, 1), { fg: theme.muted, bg: theme.background })
    ui.look.focused = false
    ui.redraw()
    assert.equal(look(0, 0).bg, theme.selection)
    // In the terminal theme, `muted` is the colour of the selection.
    assert.equal(look(2, 0).fg, name === "terminal" ? theme.text : theme.muted)
    assert.equal(look(7, 0).bg, theme.selection)
  }
})

test("an item is found by its id, even under a folded one", () => {
  const child = item("child", 1)
  const items = [item("one"), item("parent"), child]
  const ui = openList(items, { folded: ["parent"] })
  goToId(ui.list, "child")
  assert.equal(currentItem(ui.list)?.id, "child")
  goToId(ui.list, "missing")
  assert.equal(currentItem(ui.list)?.id, "child")
})

describe("the mouse", () => {
  const sections = [
    header("one"),
    ...numbered(4),
    header("two"),
    ...["a", "b", "c", "d"].map((label) => item(label)),
  ]

  test("a line of the view gives its item, but not a header nor an empty line", () => {
    const ui = openList(sections, { rows: 4 })
    const lines = () =>
      [-1, 0, 1, 2, 3, 4].map((line) => {
        goToLine(ui.list, line)
        return ui.current()
      })
    assert.deepEqual(lines(), ["item 1", "item 1", "item 1", "item 2", "item 3", "item 3"])
    ui.press("G")
    assert.equal(ui.list.offset, 6)
    assert.deepEqual(lines(), ["d", "a", "b", "c", "d", "d"])
    ui.terminal.resize(24, 20)
    ui.terminal.settle()
    goToLine(ui.list, 15)
    assert.equal(ui.current(), "d")
  })

  test("scrolling reaches both ends, whatever the height, with the cursor in view", () => {
    for (let rows = 1; rows <= 12; rows++) {
      for (const distance of [1, 3]) {
        const ui = openList(sections, { rows })
        const scroll = (by: number) => {
          for (let turn = 0; turn < sections.length; turn++) {
            scrollList(ui.list, by)
            ui.redraw()
            assert.ok(ui.cursorRow() >= 0, `${rows} rows, by ${by}`)
          }
        }
        scroll(distance)
        assert.match(ui.screen(), /d$/)
        scroll(-distance)
        assert.match(ui.screen(), rows === 1 ? /^item 1$/ : /^one\nitem 1/)
      }
    }
  })

  test("the cursor stays on its item while it is in view", () => {
    const ui = openList(numbered(100), { rows: 10 })
    ui.press("5 j")
    for (const [distance, current, first] of [
      [3, "item 6", "item 4"],
      [3, "item 7", "item 7"],
      [-3, "item 7", "item 4"],
      [-50, "item 7", "item 1"],
      [500, "item 91", "item 91"],
      [-3, "item 91", "item 88"],
      [-10, "item 87", "item 78"],
    ] as const) {
      scrollList(ui.list, distance)
      ui.redraw()
      assert.deepEqual([ui.current(), ui.terminal.screen()[0]], [current, first])
    }
  })

  test("a list without a cursor scrolls too", () => {
    const ui = openList(
      ["a", "b", "c"].map((label) => header(label)),
      { rows: 2 },
    )
    scrollList(ui.list, 3)
    ui.redraw()
    assert.equal(ui.screen(), "b\nc")
    assert.equal(ui.current(), null)
  })
})
