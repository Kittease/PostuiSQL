// The panels, the sizes of the screen, the themes, the keys of the shell, the help and leaving.
import { themeNames } from "../../../src/core/index.ts"
import {
  focusPanel,
  notify,
  openObject,
  setTheme,
  showTab,
  toggleZoom,
} from "../../../src/ui/actions.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "shop-local",
  "Relations",
  "PostuiSQL needs a terminal",
  "The server closed",
  "j k scroll · / search · Esc close",
  "x does nothing here. Esc closes.",
]

export async function run(): Promise<void> {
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
    "x",
    "G",
    "escape",
  ]) {
    ui.press(...keys.split(" "))
    console.log(keys, ui.screen())
  }

  let mayQuit = false
  ui.app.guardQuit(() => mayQuit)
  ui.press("q")
  console.log(ui.stops())
  mayQuit = true
  ui.press("q")
  console.log(ui.stops())
}
