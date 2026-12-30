// Reads and changes the header of a snippet, and keeps snippets in files.
import { join } from "node:path"
import { writeConfigFile } from "../../../src/config/files.ts"
import { configLocations, systemEnvironment } from "../../../src/config/paths.ts"
import { parseSnippetHeader, patchSnippetHeader } from "../../../src/config/snippet-header.ts"
import { createSnippetStore, parseSnippet, snippetTree } from "../../../src/config/snippets.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["sales/2026/may"]

export async function run(): Promise<void> {
  const system = systemEnvironment()
  const { user } = configLocations(system)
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
}
