// The layouts with a name: `:layout` with each of its arguments, Ctrl+w Space, and the file.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { defaultSettings, parsePanelLayout, writePanelLayout } from "../../../src/core/index.ts"
import { chosenLayout } from "../../../src/ui/panel-sizes/arrangement.ts"
import { panelSizesPath } from "../../../src/ui/panel-sizes/panel-sizes.ts"
import { openUiTest, type UiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  'layout = 1/2/3/4 | 5/6 profiles Layout default: "1/2/3/4 | 5/6"',
  "layout review = 2/5 | 6 results Layout review.",
  "5 ctrl+w > = (2/5):75 | 6 results ",
  "ctrl+w space = 1/2/3/4 | 5/6 results Layout default. :layout (2/5):75 | 6 brings back the one you had.",
  "2 ctrl+w space = 2/5 | 6 results Layout review.",
  "layout 6/(2 | 5:30%) = 6/(2 | 5:30%) results ",
  'layout = 6/(2 | 5:30%) results Layout review, changed: "6/(2 | 5:30%)"',
  "layout 5 | 7 = 6/(2 | 5:30%) results There is no panel 7, at character 5. The panels are 1 to 6.",
  'layout left = 6/(2 | 5:30%) results There is no layout "left". Choose one of: default, focus, review. Or write one, such as 5 | 6.',
  '{"name":"review","layout":"6/(2 | 5:30%)"}',
  "again = 6/(2 | 5:30%) results ",
  "layout reset = 2/5 | 6 results Layout review. :layout 6/(2 | 5:30%) brings back the one you had.",
  '{"name":"review"}',
]

function show(step: string, { app }: UiTest): void {
  const { focus, notifications } = app.state
  const said = notifications.map(({ message }) => message).join(" / ")
  console.log(`${step} = ${writePanelLayout(chosenLayout(app.state))} ${focus} ${said}`)
  app.state.notifications = []
}

/** Types a command, or presses keys when the step has some. */
function follow(step: string, ui: UiTest): void {
  if (step.startsWith("layout")) {
    ui.press(":")
    ui.terminal.type(step)
    ui.press("enter")
  } else {
    ui.press(...step.split(" "))
  }
  show(step, ui)
}

export async function run(): Promise<void> {
  const services = createFakeServices()
  services.config.loadedSettings = {
    value: {
      ui: defaultSettings.ui,
      theme: defaultSettings.theme,
      keys: defaultSettings.keys,
      editor: defaultSettings.editor,
      grid: defaultSettings.grid,
      layout: [
        { name: "focus", layout: parsePanelLayout("5 | 6") },
        { name: "review", layout: parsePanelLayout("2/5 | 6") },
      ],
    },
    problems: [],
  }
  const path = panelSizesPath(services)
  const ui = openUiTest({ columns: 160, rows: 50, services })
  await ui.settle()
  for (const step of [
    "layout",
    "layout review",
    "5 ctrl+w >",
    "ctrl+w space",
    "2 ctrl+w space",
    "layout 6/(2 | 5:30%)",
    "layout",
    "layout 5 | 7",
    "layout left",
  ]) {
    follow(step, ui)
  }
  console.log(ui.screen())
  ui.app.detach()
  await ui.app.idle()
  console.log((services.files.contents.get(path) ?? "").trim())

  const next = openUiTest({ services })
  await next.settle()
  show("again", next)
  follow("layout reset", next)
  console.log(next.screen())
  next.app.detach()
  await next.app.idle()
  console.log((services.files.contents.get(path) ?? "").trim())
}
