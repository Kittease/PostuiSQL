// What a terminal can lack: glyphs, colours, and keys of their own for Backspace and Ctrl+Space.
import type { ColorDepth } from "tui"
import { colorDepth } from "../../../src/ui/color-depth.ts"
import { openSample } from "../../../src/ui/demo.ts"
import { backspaceIn } from "../../../src/ui/standard-streams.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "+- 1 Profiles",
  "* shop-local",
  '"inverse":true',
  "win32 truecolor none",
  "sql results sql profiles sql queries changes",
  "127,127",
]

export async function run(): Promise<void> {
  for (const colors of ["truecolor", "16", "none"] as const satisfies readonly ColorDepth[]) {
    const ui = openUiTest({ colors })
    ui.app.run(() => openSample(ui.app))
    await ui.settle()
    ui.press(":")
    ui.terminal.type("set ui.glyphs ascii")
    ui.press("enter")
    console.log(colors, ui.screen())
    const at = ui.terminal.find("1064")
    console.log(JSON.stringify(ui.terminal.cell(at?.x ?? 0, at?.y ?? 0)))
  }

  for (const platform of ["win32", "linux"]) {
    console.log(platform, colorDepth({}, platform, true), colorDepth({}, platform, false))
  }

  const ui = openUiTest()
  await ui.settle()
  ui.update((state) => {
    state.focus = "sql"
  })
  const visited: string[] = [ui.app.state.focus]
  for (const bytes of ["\n", "\x1b[107;5u", "\b", "\f", "\x1b[Z", "\x17W"]) {
    ui.terminal.input(bytes)
    visited.push(ui.app.state.focus)
  }
  console.log(visited.join(" "))
  ui.update((state) => {
    state.focus = "sql"
  })
  ui.press("i")
  ui.terminal.type("sel")
  ui.press("escape")
  console.log(ui.app.typing(), ui.screen())
  for (const bytes of ["\0", "\x0e"]) {
    ui.terminal.input(bytes)
    console.log(ui.screen())
  }
  for (const bytes of [
    [8, 8],
    [27, 8],
    [97, 8],
  ]) {
    console.log(backspaceIn(Uint8Array.from(bytes)).join(","))
  }
}
