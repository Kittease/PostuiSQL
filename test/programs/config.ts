// Uses every part of `src/config` that touches the system or parses text, and prints the results.
// `test/config-native.test.ts` runs it with Node and as a native executable.
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { writeConfigFile } from "../../src/config/files.ts"
import { configLocations, systemEnvironment, userDirectory } from "../../src/config/paths.ts"
import { loadSettings } from "../../src/config/settings.ts"
import { parseToml, TomlError } from "../../src/config/toml/parse.ts"
import { patchToml, renameTomlKey } from "../../src/config/toml/patch.ts"

const text = `# Profiles
title = 'C:\\path' # literal
numbers = [1_000, 0xff, -2.5e-3, inf]

# Local
[profiles.shop]
port = 5432 # default
tags = [
  "a", # first
]
[profiles.old]
sql = """
SELECT "é"
FROM t"""

[[blocks]]
size = { w = 1, h.min = 2 }
`

const system = systemEnvironment()
const windows = {
  ...system,
  platform: "win32" as const,
  env: { USERPROFILE: "C:\\Users\\Ada" },
}
console.log(userDirectory(windows))
console.log(JSON.stringify(configLocations(system)))
console.log(JSON.stringify(configLocations(system, ".")))

const values = parseToml(text, "profiles.toml")
console.log(JSON.stringify(values))
const patched = patchToml(
  text,
  {
    ...values,
    numbers: [1000, 255, 3, 0.5],
    profiles: { shop: { port: 6543, tags: ["a", "b"] }, new: { sql: 'SELECT 1\n"x"', on: true } },
    blocks: [{ size: { w: 1, h: { min: 3 } } }, { title: "\u0001😀" }],
  },
  "profiles.toml",
)
const renamed = renameTomlKey(patched, ["profiles", "shop"], "my shop", "profiles.toml")
console.log(renamed)

const { user } = configLocations(system)
const file = join(user, "state", "profiles.toml")
writeConfigFile(file, text, "user")
writeConfigFile(file, renamed, "user")
console.log(readFileSync(file, "utf8") === renamed, readdirSync(join(user, "state")).join())
console.log((statSync(file).mode & 0o777).toString(8), (statSync(user).mode & 0o777).toString(8))

const locations = configLocations(system)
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
const shared = join(locations.repository ?? "", "config.toml")
writeConfigFile(
  shared,
  '[keys]\ngrid.delete-row = []\n[editor]\ncommand = "sh"\n[grid]\nwindow_size = 50\n[nope]\n',
  "repository",
)
console.log(JSON.stringify(loadSettings(locations)))
writeConfigFile(shared, "[ui", "repository")
console.log(JSON.stringify(loadSettings(locations)))

try {
  parseToml("a = 1\nb = nope\n", "profiles.toml")
} catch (error) {
  if (error instanceof TomlError) {
    console.log(error.name, error.line, error.column, error.message)
  }
}
try {
  writeConfigFile(join(file, "below-a-file"), "", "user")
} catch (error) {
  console.log(error instanceof Error && error.message.startsWith("Could not save "))
}
