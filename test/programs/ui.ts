// Draws the app on fakes in every situation the shell handles, and prints the screens.
// `test/ui-native.test.ts` runs it with Node and as a native executable.
import { createTestApp } from "tui"
import { createFakeServices } from "../../src/core/fakes/index.ts"
import { cancelledError, defaultSettings, themeNames } from "../../src/core/index.ts"
import {
  focusPanel,
  notify,
  openObject,
  setTheme,
  showTab,
  toggleZoom,
} from "../../src/ui/actions.ts"
import { busy } from "../../src/ui/busy.ts"
import { chartData } from "../../src/ui/charts/index.ts"
import {
  fieldsOf,
  openChart,
  orderFields,
  orderRows,
  salesFields,
  salesRows,
} from "../../src/ui/charts/testing.ts"
import { confirm, form, prompt, select } from "../../src/ui/components/dialog.ts"
import {
  createList,
  fold,
  type ListItem,
  moveCursor,
  setItems,
  startSearch,
  toggleFold,
  typePattern,
} from "../../src/ui/components/list.ts"
import { drawLabel, drawList } from "../../src/ui/components/list-view.ts"
import { openSample } from "../../src/ui/demo.ts"
import { cellRenderer, fitCell } from "../../src/ui/grid/cells.ts"
import { columnOf, maxColumnWidth } from "../../src/ui/grid/columns.ts"
import { Grid } from "../../src/ui/grid/grid.ts"
import { plainColumns, SyntheticSource } from "../../src/ui/grid/testing.ts"
import { typeSampleKinds, typeSampleRows } from "../fixtures/type-samples.ts"
import { openUiTest } from "../helpers/ui.ts"

const ui = openUiTest()
console.log(ui.screen())
await ui.settle()
console.log(ui.screen())

ui.update((state) => {
  state.profile = state.profiles.items[2] ?? null
  openObject(state, { kind: "table", relation: { schema: "public", name: "événements 漢字" } })
  showTab(state, "relations")
  focusPanel(state, "results")
  notify(state, "Nothing is written until you apply.", "warning")
})
for (const [columns, rows] of [
  [160, 50],
  [60, 16],
  [40, 10],
] as const) {
  ui.terminal.resize(columns, rows)
  console.log(ui.screen())
}

ui.terminal.resize(80, 24)
ui.update(toggleZoom)
console.log(ui.screen())

ui.app.run(() => Promise.reject(new Error("The server closed the connection.")))
await ui.settle()
console.log(ui.screen(), JSON.stringify(ui.terminal.cell(0, 0)))

for (const name of themeNames) {
  ui.update((state) => setTheme(state, name))
  const title = ui.terminal.find("Relations")
  const cells = [ui.terminal.cell(0, 0), ui.terminal.cell(title?.x ?? 0, title?.y ?? 0)]
  console.log(name, JSON.stringify(cells))
}

// The editor: colours, wide characters, a paste, a selection, a search, undo and a long line.
ui.press("g", "5", "i")
ui.terminal.input(
  "\x1b[200~SELECT sum(x), 'é漢' -- note\r\nFROM t /* a\r\nb */ WHERE a > :b\x1b[201~",
)
console.log(ui.screen(), JSON.stringify(ui.terminal.frame.cursor))
for (const keys of [
  "escape",
  "2 k",
  "V",
  "escape",
  "/ s u m enter",
  "u",
  "ctrl+r",
  "y y",
  "9 9 p",
  "A x",
  "escape",
  "0",
]) {
  ui.press(...keys.split(" "))
  const cells = [30, 34, 41, 45].map((x) => ui.terminal.cell(x, 1))
  console.log(keys, ui.screen(), JSON.stringify([cells, ui.terminal.frame.cursor]))
}
ui.press("g", "6")

// Every kind of key: a sequence, a count, a modifier, the help and its scrolling, a refusal.
for (const keys of [
  "+",
  "g 2",
  "2 ctrl+w",
  "w",
  "ctrl+l",
  "[",
  "?",
  "ctrl+d",
  "k",
  "G",
  "escape",
]) {
  ui.press(...keys.split(" "))
  console.log(keys, ui.screen())
}

// A list in a panel, and its search. The messages before are dismissed, to see its own.
ui.press("escape", "escape", "escape")
for (const keys of ["g 1", "2 j", "/", "r o d backspace", "enter", "n", "/ z", "enter", "g g"]) {
  ui.press(...keys.split(" "))
  console.log(keys, ui.screen(), JSON.stringify(ui.terminal.cell(4, 3)))
}

const tree = createList(["audit"])
const items = ["audit", "public"].flatMap((schema): ListItem[] => [
  { id: schema, label: schema, kind: "branch", depth: 0 },
  { id: `${schema}.événements`, label: "événements 漢字", kind: "item", depth: 1 },
])
setItems(tree, [{ id: "title", label: "Schemas", kind: "header", depth: 0 }, ...items])
const treeScreen = createTestApp({
  columns: 16,
  rows: 5,
  view: (frame) => {
    const look = { focused: true, empty: "Nothing", drawRow: drawLabel }
    drawList({ frame, theme: ui.app.state.theme, rect: frame.rect }, tree, look)
  },
})
for (const change of [
  () => toggleFold(tree),
  () => moveCursor(tree, 3),
  () => fold(tree),
  () => startSearch(tree),
  () => typePattern(tree, "漢"),
  () => typePattern(tree, "x"),
]) {
  change()
  treeScreen.frame.redraw()
  console.log(treeScreen.screen().join("\n"), tree.cursor, tree.offset)
}

// The messages queue and expire, and what is running is shown until it is cancelled.
ui.press("escape", "escape", "escape")
ui.update((state) => {
  notify(state, "Copied.", "success")
  notify(state, "The server is slow.", "warning")
})
console.log(ui.screen())
ui.advance(4000)
console.log(ui.screen())
ui.app.run(() =>
  busy(ui.app, { label: "Connecting to shop" }, (signal) => {
    return new Promise<void>((_, reject) => {
      signal.addEventListener("abort", () => reject(cancelledError()))
    })
  }),
)
ui.advance(1200)
ui.advance(0)
console.log(ui.screen())
ui.press("ctrl+c")
await ui.settle()
console.log(ui.screen())
ui.press("escape", "ctrl+c")
console.log(ui.screen())

// Every dialog, one after the other, as an effect asks them.
ui.app.run(async () => {
  const name = await prompt(ui.app, { title: "Name", value: "shop" })
  const scope = await select(ui.app, {
    title: "Save in",
    options: [
      { value: "repo", label: "this repository" },
      { value: "user", label: "your home folder" },
    ],
  })
  const values = await form(ui.app, {
    title: "Profile",
    message: "How to reach the server.",
    fields: [
      { name: "host", label: "Host", required: true },
      { name: "port", label: "Port", kind: "integer", value: "543x" },
      { name: "password", label: "Password", kind: "password", value: "漢字" },
      { name: "readOnly", label: "Read-only", kind: "toggle" },
    ],
  })
  const sure = await confirm(ui.app, { title: "Drop", message: "Drop it all?", danger: true })
  const cancelled = await prompt(ui.app, { title: "Never answered" })
  console.log(name, scope, values?.host, values?.port, values?.readOnly, sure, cancelled)
})
for (const keys of [
  "backspace 2 enter",
  "j /",
  "h o m enter enter",
  "enter",
  "d b tab enter",
  "backspace tab left x tab l enter",
  "l",
  "enter",
  "escape",
]) {
  await ui.settle()
  console.log(keys, ui.screen(), JSON.stringify(ui.terminal.frame.cursor))
  ui.press(...keys.split(" "))
}
await ui.settle()
console.log(ui.screen())

// The grid: real rows, then a million of them, read and counted while the cursor moves.
ui.press("escape")
ui.app.run(() => openSample(ui.app))
await ui.settle()
console.log(ui.screen())
const source = new SyntheticSource(1_000_000, 60)
const columns = plainColumns(source)
const grid = new Grid({ source, columns, windowSize: 200, run: ui.app.run })
ui.update((state) => {
  state.grid = grid
})
for (const keys of [
  "j",
  "2 ctrl+d",
  "2 0 l",
  "G",
  "$",
  "ctrl+b",
  "5 0 0 g g",
  "0",
  "9 9 9 9 9 9 9 j",
]) {
  ui.press(...keys.split(" "))
  console.log(keys, ui.screen())
  await ui.settle()
  console.log(ui.screen())
}
source.failNext(new Error("The rows could not be read."))
ui.press("4", "0", "0", "0", "G")
await ui.settle()
console.log(ui.screen(), JSON.stringify([source.offsets, source.cancelled, source.counts]))
grid.close()
await ui.settle()
console.log(source.closed)

// Every type of the seed, then values far longer than what is read of them.
const samples = new Grid({
  source: new SyntheticSource(
    typeSampleRows.length,
    typeSampleKinds.length,
    (row, column) => typeSampleRows[row]?.[column] ?? null,
  ),
  columns: typeSampleKinds.map(([name, kind]) =>
    columnOf(name, kind, { primary: name === "id", foreign: name === "a_bigint" }),
  ),
  windowSize: 200,
  run: ui.app.run,
})
ui.update((state) => {
  state.grid = samples
})
ui.terminal.resize(160, 50)
await ui.settle()
for (const keys of ["0", "6 l", "6 l", "6 l", "$"]) {
  ui.press(...keys.split(" "))
  console.log(keys, ui.screen())
}
ui.terminal.resize(80, 24)
const drawCell = cellRenderer("NULL")
for (const [kind, piece] of [
  ["text", "a\n漢🎉"],
  ["json", '{"a b" :  "\\"" }, '],
  ["array", "e\u0301\u202e"],
  ["bytea", "\\x00"],
] as const) {
  const column = columnOf("a", kind, { primary: false, foreign: true })
  const cell = drawCell(piece.repeat(200_000), column, ui.app.state.theme)
  console.log(JSON.stringify([cell, fitCell(cell, maxColumnWidth), fitCell(cell, 3)]))
}

let mayQuit = false
ui.app.guardQuit(() => mayQuit)
ui.press("q")
console.log(ui.stops())
mayQuit = true
ui.press("q")
console.log(ui.stops())

for (const [type, y] of [
  ["bar", ["revenue", "balance"]],
  ["stacked-bar", ["revenue", "cost", "balance"]],
  ["hbar-stacked", ["cost"]],
  ["line", ["revenue", "balance"]],
  ["area", ["revenue", "cost", "balance"]],
] as const) {
  const data = chartData(salesFields, salesRows, {
    type,
    x: "month",
    y,
    series: null,
    decimals: null,
  })
  for (const [columns, rows] of [
    [80, 24],
    [20, 5],
    [5, 2],
  ] as const) {
    console.log(openChart(type, data, columns, rows).screen)
  }
}

const tile = chartData(fieldsOf("revenue", "previous"), [["884120.125", "931200.25"]], {
  type: "value",
  x: null,
  y: ["revenue", "previous"],
  series: null,
  decimals: 2,
})
const exact = chartData(fieldsOf("bytes"), [["9007199254740992.995"]], {
  type: "value",
  x: null,
  y: ["bytes"],
  series: null,
  decimals: 2,
})
const block = { type: "table", x: null, y: [], series: null, decimals: 1 } as const
const orders = chartData(orderFields, orderRows, block)
for (const [columns, rows] of [
  [80, 24],
  [30, 5],
  [5, 2],
] as const) {
  console.log(openChart("value", tile, columns, rows).screen)
  console.log(openChart("value", exact, columns, rows).screen)
  console.log(openChart("table", orders, columns, rows).screen)
}

// A time axis, with each kind of tick, a gap and rows that are not in order.
for (const dates of [
  ["2026-03-15 09:00:10+01", "2026-03-15 09:00:55+01", "2026-03-15 09:00:30.5+01"],
  ["2026-03-14 18:00:00", "2026-03-15 03:30:00", "2026-03-15 18:00:00"],
  ["2025-12-20", "2026-01-04", "2026-01-28"],
  ["2025-10-01", "2026-06-01", "2026-02-01"],
  ["0950-01-01", "2026-06-01", "1500-02-01"],
]) {
  const rows = dates.map((date, index) => [date, String(index * 7 - 3), index === 1 ? null : "5"])
  const spec = { type: "line", x: "day", y: ["a", "b"], series: null, decimals: null } as const
  const data = chartData(fieldsOf("day", "a", "b"), rows, spec)
  for (const [columns, rows] of [
    [80, 12],
    [20, 5],
  ] as const) {
    console.log(openChart("line", data, columns, rows).screen)
  }
}

// Keys from the configuration: one that applies, one that conflicts, one for no action.
const services = createFakeServices()
const file = "/work/shop/.postuisql/config.toml"
const keys = [
  { context: null, action: "panel.zoom", keys: ["Z"], file },
  { context: null, action: "app.quit", keys: ["g"], file },
  { context: "panel:sql", action: "panel.zom", keys: [], file },
]
services.config.loadedSettings = {
  value: {
    ui: defaultSettings.ui,
    theme: defaultSettings.theme,
    keys,
    editor: defaultSettings.editor,
    grid: defaultSettings.grid,
  },
  problems: [],
}
const remapped = openUiTest({ services })
console.log(remapped.screen(), JSON.stringify(remapped.app.problems))
remapped.press("Z", "?")
console.log(remapped.screen())
