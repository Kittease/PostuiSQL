// The logo of the empty Results panel: its cells, with the colours of a theme and with the 16 of the
// terminal.
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["▄██▄████▄██▄", "#3a4585", "12/15"]

export async function run(): Promise<void> {
  for (const theme of ["dark", "light", "terminal"] as const) {
    const ui = openUiTest({ theme })
    await ui.settle()
    console.log(theme, ui.screen())
    for (let y = 11; y < 18; y++) {
      const cells = Array.from({ length: 16 }, (_, x) => ui.terminal.cell(45 + x, y))
      console.log(cells.map(({ text, fg, bg }) => `${text}${fg}/${bg}`).join(" "))
    }
  }
}
