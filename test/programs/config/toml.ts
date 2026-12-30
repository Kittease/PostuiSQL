// Reads TOML, changes it in place, and refuses what is wrong or nested too deep.
import { maxDepth, parseToml, TomlError, TomlList } from "../../../src/config/toml/parse.ts"
import { patchToml, renameTomlKey } from "../../../src/config/toml/patch.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "8 texts are nested too deep",
  "TomlError 2 5 profiles.toml:2:5: nope is not a value",
  "true nested.toml:2:",
]

export async function run(): Promise<void> {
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
  let refused = 0
  for (const nested of [...deepTexts(maxDepth + 1), ...deepTexts(100_000)]) {
    try {
      parseToml(`# deep\n${nested}`, "nested.toml")
      console.log("read")
    } catch (error) {
      refused++
      console.log(error instanceof TomlError, error instanceof Error ? error.message : "")
    }
  }
  // Four notations, one level past the limit and far past it.
  console.log(`${refused} texts are nested too deep`)

  try {
    parseToml("a = 1\nb = nope\n", "profiles.toml")
  } catch (error) {
    if (error instanceof TomlError) {
      console.log(error.name, error.line, error.column, error.message)
    }
  }
}
