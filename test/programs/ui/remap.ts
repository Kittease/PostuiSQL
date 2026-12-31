// Keys from the configuration: one that applies, one that conflicts, one for no action.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { defaultSettings } from "../../../src/core/index.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["2 problems in config.toml", "Z zoom"]

export async function run(): Promise<void> {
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
      layout: defaultSettings.layout,
    },
    problems: [],
  }
  const remapped = openUiTest({ services })
  console.log(remapped.screen(), JSON.stringify(remapped.app.problems))
  remapped.press("Z", "?")
  console.log(remapped.screen())
}
