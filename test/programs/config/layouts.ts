// Reads the names of [layout] in config.toml of both scopes, with mistakes on several lines.
import { join } from "node:path"
import { writeConfigFile } from "../../../src/config/files.ts"
import { configLocations, systemEnvironment } from "../../../src/config/paths.ts"
import { loadSettings } from "../../../src/config/settings.ts"
import { writePanelLayout } from "../../../src/core/index.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "focus: 6 | 5",
  "review: (2/5):70 | 6",
  "wide: 6/(1/2/3/4 | 5)",
  "7 layout.twice",
  "config.toml:7: layout.twice: Panel 5 is written twice, at characters 1 and 7. Keep only one. It is ignored.",
  '4 layout."my layout"',
  '5 layout.sizes must be a layout in quotes, such as "5 | 6". It is ignored.',
]

export async function run(): Promise<void> {
  const locations = configLocations(systemEnvironment())
  writeConfigFile(
    join(locations.user, "config.toml"),
    `[ui]
mouse = false

[layout]
focus = "5 | 6"
review = "(2/5):70 | 6"
twice = "5 | 6/5"
`,
    "user",
  )
  writeConfigFile(
    join(locations.repo ?? "", "config.toml"),
    `[layout]
wide = "6/(1/2/3/4 | 5)"
focus = "6 | 5"
"my layout" = "5"
sizes = [70, 30]
`,
    "repo",
  )
  const { value, problems } = loadSettings(locations)
  for (const { name, layout } of value.layout) {
    console.log(`${name}: ${writePanelLayout(layout)}`)
  }
  for (const { line, key, message } of problems) {
    console.log(line, key)
    console.log(message.slice(message.indexOf("config.toml")))
    console.log(line, message.slice(message.indexOf("layout.")))
  }
}
