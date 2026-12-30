// Uses every part of `src/config` that touches the system or parses text, and prints the results.
// `test/config-native.test.ts` runs it with Node and as a native executable.
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { writeConfigFile } from "../../src/config/files.ts"
import { configLocations, systemEnvironment, userDirectory } from "../../src/config/paths.ts"
import { createProfileStore } from "../../src/config/profiles.ts"
import { createReportStore, reportRows } from "../../src/config/reports.ts"
import { loadSettings } from "../../src/config/settings.ts"
import { parseSnippetHeader, patchSnippetHeader } from "../../src/config/snippet-header.ts"
import { createSnippetStore, parseSnippet, snippetTree } from "../../src/config/snippets.ts"
import { maxDepth, parseToml, TomlError, TomlList } from "../../src/config/toml/parse.ts"
import { patchToml, renameTomlKey } from "../../src/config/toml/patch.ts"
import type { Report, ReportBlock, Scope } from "../../src/core/index.ts"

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
    numbers: new TomlList([1000, 255, 3, 0.5]),
    profiles: {
      shop: { port: 6543, tags: new TomlList(["a", "b"]) },
      new: { sql: 'SELECT 1\n"x"', on: true },
    },
    blocks: new TomlList([{ size: { w: 1, h: { min: 3 } } }, { title: "\u0001😀" }]),
  },
  "profiles.toml",
)
const renamed = renameTomlKey(patched, ["profiles", "shop"], "my shop", "profiles.toml")
console.log(renamed)

// As deep as a file can be, then so deep that it would overflow the stack without a limit.
const deepTexts = (depth: number) => [
  `a = ${"[".repeat(depth)}1${"]".repeat(depth)}\n`,
  `a = ${"{ b = ".repeat(depth)}1${" }".repeat(depth)}\n`,
  `a${".b".repeat(depth)} = 1\n`,
  `[a${".b".repeat(depth - 1)}]\nc = 1\n`,
]
for (const nested of deepTexts(maxDepth)) {
  const table = parseToml(nested, "nested.toml")
  console.log(patchToml(nested, table, "nested.toml") === nested)
  const changed = parseToml(nested.replace("1", "2"), "nested.toml")
  console.log(patchToml(nested, changed, "nested.toml") === nested.replace("1", "2"))
  console.log(patchToml(nested, { a: new TomlList([table, 2]) }, "nested.toml"))
  // An async function has a stack of its own in the native build.
  const patchLater = async () => {
    await null
    return patchToml("", parseToml(nested, "nested.toml"), "nested.toml")
  }
  console.log((await patchLater()).length)
}
for (const nested of [...deepTexts(maxDepth + 1), ...deepTexts(100_000)]) {
  try {
    parseToml(`# deep\n${nested}`, "nested.toml")
    console.log("read")
  } catch (error) {
    console.log(error instanceof TomlError, error instanceof Error ? error.message : "")
  }
}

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
const shared = join(locations.repo ?? "", "config.toml")
writeConfigFile(
  shared,
  '[keys]\ngrid.delete-row = []\n[editor]\ncommand = "sh"\n[grid]\nwindow_size = 50\n[nope]\n',
  "repo",
)
console.log(JSON.stringify(loadSettings(locations)))
writeConfigFile(shared, "[ui", "repo")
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

const snippet = `\ufeff/* MIT */\r
-- @title Été\r
-- @param since date = 2026-01-01\r
-- @param n\r
-- @chart bar x="Mon ""th" y=a, b series=s\r
-- @chart pie\r
-- @titel\r
SELECT :since, :n -- @title no\r
`
const header = parseSnippetHeader(snippet)
console.log(JSON.stringify(header))
console.log(patchSnippetHeader(snippet, header.metadata) === snippet)
const changed = patchSnippetHeader(snippet, {
  title: "A\nB",
  description: "new",
  params: [
    { name: "n", type: "int", defaultValue: "" },
    { name: "until", type: null, defaultValue: "x" },
  ],
  chart: { type: "line", x: "d", y: ["Total net"], series: null, decimals: null },
})
console.log(JSON.stringify(changed))
try {
  patchSnippetHeader("", {
    ...header.metadata,
    params: [{ name: "a b", type: "", defaultValue: "" }],
  })
} catch (error) {
  console.log(error instanceof Error ? error.message : "")
}

const store = createSnippetStore(configLocations(system))
await store.save(parseSnippet({ scope: "repo", name: "sales/2026/may" }, snippet))
await store.save(parseSnippet({ scope: "repo", name: "sales/june" }, "SELECT 1"))
await store.save(parseSnippet({ scope: "user", name: "sales/june" }, ""))
writeConfigFile(join(user, "queries", "notes.md"), "", "user")
await store.rename({ scope: "repo", name: "sales/june" }, "June")
const listed = await store.list()
console.log(JSON.stringify(listed))
console.log(JSON.stringify(snippetTree(listed.value)))
console.log(listed.value[1]?.text === snippet)
await store.remove({ scope: "repo", name: "June" })
console.log(JSON.stringify(await store.read({ scope: "repo", name: "June" })))
for (const attempt of [
  () => store.save(parseSnippet({ scope: "repo", name: "../a" }, "")),
  () => store.rename({ scope: "repo", name: "gone" }, "b"),
]) {
  try {
    await attempt()
  } catch (error) {
    console.log(error instanceof Error ? error.message : "")
  }
}

const { repo = "" } = locations
const profileStore = createProfileStore({ user, repo })
const shop = {
  scope: "repo" as const,
  name: "shop",
  host: "localhost",
  port: 5432,
  database: "shop",
  user: "postgres",
  sslMode: "prefer" as const,
  sslRootCert: null,
  readOnly: false,
}
const saved = await profileStore.save({ ...shop, password: "typed" })
console.log(JSON.stringify(saved))
await profileStore.save({ ...shop, scope: "user", port: 6543 })
await profileStore.save({ ...shop, name: "old", sslRootCert: "ca.pem" })
await profileStore.rename({ scope: "repo", name: "old" }, "my replica")
await profileStore.save({ ...shop, name: "gone" })
await profileStore.save({ ...shop, name: "checked", sslMode: "verify-full", sslRootCert: "system" })
await profileStore.remove({ scope: "repo", name: "gone" })
const profilesFile = join(repo, "profiles.toml")
const profilesText = readFileSync(profilesFile, "utf8")
console.log(profilesText)
console.log(JSON.stringify(await profileStore.list()))
const refused = '[profiles.shop]\nhost = "a,b"\npassword = "x"\n[profiles.constructor]\nport = 0\n'
for (const content of [refused, "[profiles.shop]\npassword = typed\n", "[profiles.shop"]) {
  writeConfigFile(profilesFile, content, "repo")
  console.log(JSON.stringify(await profileStore.list()))
}
try {
  await profileStore.save({ ...shop, scope: "user", name: "a/b", port: 0 })
} catch (error) {
  console.log(error instanceof Error && error.message)
}

const reports = createReportStore(configLocations(system))
const dashboard = `title = "Sales" # shown on Mondays
refresh = "90s"
[params]
top = 10
[[blocks]]
title = "May"
query = 'queries/sales/2026/may.sql'
type = "bar"
x = "month"
y = "revenue"
width = 2
[[blocks]]
title = "Both"
query = "queries/a.sql"
sql = "SELECT 1"
[[blocks]]
query = "queries/gone.sql"
type = "table"
row = 0
colour = "red"
`
const dashboardFile = join(locations.repo ?? "", "reports", "sales.toml")
writeConfigFile(dashboardFile, dashboard, "repo")
writeConfigFile(join(user, "reports", "wrong.toml"), "title = ", "user")
const listedReports = await reports.list()
console.log(JSON.stringify(listedReports))
const [sales] = listedReports.value
if (sales !== undefined) {
  await reports.save(sales)
  console.log(readFileSync(dashboardFile, "utf8") === dashboard)
  const added: ReportBlock = {
    title: "Été",
    source: { kind: "sql", sql: 'SELECT "é"\nFROM t' },
    chart: { type: "line", x: "d", y: ["a", "b"], series: "s", decimals: null },
    row: 1,
    width: 1,
  }
  const [first, ...others] = sales.blocks
  const blocks = [added, ...others, ...(first === undefined ? [] : [{ ...first, width: 3 }])]
  const params = [{ name: "since", value: "2026-01-01" }]
  const change = (scope: Scope, name: string): Report => {
    return { scope, name, title: "Money", refreshSeconds: 7200, params, blocks }
  }
  await reports.save(change("repo", "sales"))
  console.log(readFileSync(dashboardFile, "utf8"))
  console.log(JSON.stringify(await reports.read({ scope: "repo", name: "sales" })))
  await reports.save(change("user", "copy"))
  console.log(readFileSync(join(user, "reports", "copy.toml"), "utf8"))
  console.log(JSON.stringify(reportRows(blocks, 80)))
  await reports.rename({ scope: "user", name: "copy" }, "Copy")
  await reports.remove({ scope: "repo", name: "sales" })
  console.log(readdirSync(join(user, "reports")).sort().join())
  for (const attempt of [
    () => reports.save({ ...sales, name: "a/b" }),
    () => reports.save({ ...sales, refreshSeconds: 0 }),
    () => reports.save({ ...sales, scope: "user", name: "wrong" }),
  ]) {
    try {
      await attempt()
    } catch (error) {
      console.log(error instanceof Error ? error.message : "")
    }
  }
}
