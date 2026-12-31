// The settings of the session: colours of single tokens, one that is wrong, `:set` and `:theme`.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { defaultSettings } from "../../../src/core/index.ts"
import { openSample } from "../../../src/ui/demo.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "is not a colour",
  '"fg":9',
  "(none)",
  "ui.null_text is ∅ until you quit.",
  "ui.mouse must be true or false.",
]

export async function run(): Promise<void> {
  const services = createFakeServices()
  const file = "/work/shop/.postuisql/config.toml"
  services.config.loadedSettings = {
    value: {
      ui: { mouse: false, theme: "light", glyphs: "unicode", nullText: "(none)" },
      theme: [
        { token: "focus", color: "bright-red", file },
        { token: "syntax.keyword", color: "#ABCDEF", file },
        { token: "series.1", color: "208", file },
        { token: "muted", color: "mauve", file },
      ],
      keys: defaultSettings.keys,
      editor: defaultSettings.editor,
      grid: { windowSize: 50 },
      layout: defaultSettings.layout,
    },
    problems: [],
  }
  const ui = openUiTest({ services })
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  ui.press("$")
  await ui.settle()
  console.log(ui.screen(), JSON.stringify(ui.app.problems), JSON.stringify(ui.app.state.theme))
  const show = () => {
    const title = ui.terminal.find("Results")
    const cells = [ui.terminal.cell(0, 0), ui.terminal.cell((title?.x ?? 0) - 4, title?.y ?? 0)]
    console.log(JSON.stringify(cells), ui.terminal.frame.mouse)
  }
  show()
  for (const line of [
    "set ui.null_text ∅",
    "set ui.mouse yes",
    "set ui.mouse true",
    "set theme.background 17",
    "set theme.focus",
    "set grid.window_size 10",
    "theme dark",
  ]) {
    ui.press(":")
    ui.terminal.type(line)
    ui.press("enter")
    console.log(line, ui.screen(), JSON.stringify(ui.app.state.notifications))
    show()
    ui.press("escape")
  }
  ui.terminal.wheel(40, 15, "down")
  console.log(ui.app.state.grid?.row, JSON.stringify(ui.app.state.settings))
}
