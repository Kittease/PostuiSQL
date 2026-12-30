// Reads config.toml of both scopes, with mistakes.
import { join } from "node:path"
import { writeConfigFile } from "../../../src/config/files.ts"
import { configLocations, systemEnvironment } from "../../../src/config/paths.ts"
import { loadSettings } from "../../../src/config/settings.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["∅"]

export async function run(): Promise<void> {
  const locations = configLocations(systemEnvironment())
  const { user } = locations
  console.log(JSON.stringify(loadSettings(locations)))
  writeConfigFile(
    join(user, "config.toml"),
    `[ui]
mouse = "no"
null_text = "∅"
[theme]
syntax.keyword = "blue"
[keys]
grid.delete-row = "x"
[keys."component:grid"]
grid.copy = ["y", "ctrl+c"]
[editor]
command = "vim"
`,
    "user",
  )
  const shared = join(locations.repo ?? "", "config.toml")
  writeConfigFile(
    shared,
    '[keys]\ngrid.delete-row = []\n[editor]\ncommand = "sh"\n[grid]\nwindow_size = 50\n[nope]\n',
    "repo",
  )
  console.log(JSON.stringify(loadSettings(locations)))
  writeConfigFile(shared, "[ui", "repo")
  console.log(JSON.stringify(loadSettings(locations)))
}
