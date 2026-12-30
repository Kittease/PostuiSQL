// The mouse: clicks and the wheel on every kind of panel, behind a dialog, and switched off.
import { confirm } from "../../../src/ui/components/dialog.ts"
import { openSample } from "../../../src/ui/demo.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "shop-staging profiles",
  "FROM sql 0:9",
  "double click edits 1060",
  "◻ results 1 selected",
  "Structure structure",
  "behind a dialog: nothing",
  "switched off: nothing",
]

export async function run(): Promise<void> {
  const ui = openUiTest({ columns: 100, rows: 40 })
  const { state } = ui.app
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const click = (text: string) => {
    const place = ui.terminal.find(text)
    ui.terminal.click(place?.x ?? 0, place?.y ?? 0)
  }
  const show = (step: string) => {
    const { cursor } = state.editor.vim.buffer
    const { grid, profiles } = state
    const cell = `${grid?.row}:${grid?.column}:${grid?.selectedCount}`
    console.log(step, state.focus, state.tab, cell, profiles.list.cursor, JSON.stringify(cursor))
    console.log(ui.screen())
  }

  click("shop-staging")
  console.log("shop-staging", state.focus)
  show("list")
  click("FROM")
  const { line, column } = state.editor.vim.buffer.cursor
  console.log("FROM", state.focus, `${line}:${column}`)
  show("editor")
  click("1060")
  show("cell")
  click("1060")
  console.log("double click edits", state.cellEditor?.text ?? "nothing")
  show("double click")
  ui.press("escape")
  const box = ui.terminal.find("◻")
  for (const row of [0, 0, 2]) {
    ui.terminal.click(box?.x ?? 0, (box?.y ?? 0) + row)
    show(`box ${row}`)
  }
  console.log("◻", state.focus, `${state.grid?.selectedCount} selected`)
  for (const direction of ["down", "down", "up"] as const) {
    for (const [x, y] of [
      [60, 30],
      [60, 3],
      [5, 10],
    ] as const) {
      ui.terminal.wheel(x, y, direction)
    }
    show(`wheel ${direction}`)
  }
  click("Structure")
  console.log("Structure", state.tab)
  show("tab")

  const everywhere = () => {
    const before = ui.screen()
    for (let y = 0; y < 40; y += 3) {
      ui.terminal.click(3, y)
      ui.terminal.click(60, y)
      ui.terminal.wheel(60, y, "down")
    }
    return ui.screen() === before ? "nothing" : "something"
  }
  ui.app.run(async () => {
    await confirm(ui.app, { title: "Sure?", message: "It cannot be undone." })
  })
  await ui.settle()
  console.log("behind a dialog:", everywhere())
  ui.press("escape", ":")
  ui.terminal.type("set ui.mouse false")
  ui.press("enter")
  console.log("switched off:", everywhere(), ui.terminal.frame.mouse)
}
