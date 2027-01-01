import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { configDocument, tokenDescriptions } from "../scripts/config-doc.ts"
import { documents, outdated } from "../scripts/docs.ts"
import { keysDocument, registeredActions, registeredCommands } from "../scripts/keys-doc.ts"
import { loadSettings, settingsFileName } from "../src/config/settings.ts"
import { createFakeServices } from "../src/core/fakes/index.ts"
import { defaultSettings, type Settings, settingDefinitions } from "../src/core/index.ts"
import { type Command, usageOf } from "../src/ui/command-line/registry.ts"
import type { Action } from "../src/ui/keymap/keymap.ts"
import { formatKeys, parseKeys } from "../src/ui/keymap/keys.ts"
import { builtInLayout } from "../src/ui/layout.ts"
import { tokenNames } from "../src/ui/theme-settings.ts"
import { openUiTest } from "./helpers/ui.ts"

// Whether docs/keys.md is up to date is checked by the release, not here: see scripts/docs.ts.
test("docs/config.md is up to date", async () => {
  const old = await outdated(
    documents.filter(({ path }) => path === "docs/config.md"),
    (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8"),
  )
  assert.deepEqual(old, [], "Run: npm run docs -- docs/config.md")
})

test("a document is out of date when it would be written differently", async () => {
  const saved = new Map([
    ["docs/a.md", "same"],
    ["docs/b.md", "old"],
  ])
  const documents = [...saved.keys()].map((path) => ({
    path,
    content: () => (path === "docs/a.md" ? "same" : "new"),
  }))
  assert.deepEqual(await outdated(documents, (path) => saved.get(path) ?? ""), ["docs/b.md"])
})

/** The keys column of the row of an action, in the section of a context. */
function keysIn(document: string, heading: string, id: string): string | undefined {
  const section = document.split("\n## ").find((part) => part.includes(heading)) ?? ""
  const row = section.split("\n").find((line) => line.includes(` | \`${id}\` | `))
  return row?.slice(2, row.indexOf(` | \`${id}\``))
}

test("the keys document lists every action with all its default keys", () => {
  const actions = registeredActions()
  const document = keysDocument(actions, [])
  assert.ok(actions.length > 20)
  for (const { id, bindings } of actions) {
    assert.ok(document.includes(`| \`${id}\` |`), id)
    for (const { context, keys } of bindings) {
      const listed = keysIn(document, `Context: \`${context}\``, id)?.split(" or ") ?? []
      const text = formatKeys(parseKeys(keys))
      // Markdown needs two backticks around code that has one.
      const code = text.includes("`") ? `\`\` ${text} \`\`` : `\`${text}\``
      assert.ok(listed.includes(code), `${id}: ${keys}`)
    }
  }
})

test("the keys document lists every command, with its other names and what follows it", () => {
  const commands = registeredCommands()
  const document = keysDocument(registeredActions(), commands)
  assert.ok(commands.length > 10)
  for (const command of commands) {
    assert.ok(
      document.includes(`| \`${usageOf(command)}\` | ${command.description} |`),
      command.name,
    )
  }
  const command = (name: string, more: Partial<Command>): Command => ({
    name,
    description: `do ${name}`,
    run: () => {},
    ...more,
  })
  const small = keysDocument(
    [],
    [command("copy", { argument: "<a|b>" }), command("quit", { aliases: ["q"] })],
  )
  assert.ok(small.includes("| `:copy <a\\|b>` | do copy |\n| `:quit or :q` | do quit |\n"))
  assert.doesNotMatch(keysDocument(registeredActions(), []), /## Commands/)
})

test("the keys document covers modes, several contexts, odd characters and no keys", () => {
  const action = (id: string, bindings: Action["bindings"]): Action => ({
    id,
    description: `do ${id}`,
    bindings,
    run: () => {},
  })
  const document = keysDocument(
    [
      action("undo", [
        { context: "component:grid", keys: "u" },
        { context: "panel:changes", keys: "U" },
      ]),
      action("complete", [{ context: "component:editor", keys: "tab", modes: ["insert"] }]),
      action("break", [{ context: "component:editor", keys: "b" }]),
      action("accept", [{ context: "component:search", keys: "enter", modes: ["command"] }]),
      action("odd", [
        { context: "global", keys: "|" },
        { context: "global", keys: "`" },
      ]),
      action("export", []),
    ],
    [],
  )
  assert.equal(keysIn(document, "`component:grid`", "undo"), "`u`")
  assert.equal(keysIn(document, "`panel:changes`", "undo"), "`U`")
  assert.match(document, /\| `tab` \| `complete` \| do complete \(insert mode\) \|/)
  assert.match(document, /\| `enter` \| `accept` \| do accept \|/)
  assert.ok(document.includes("| `\\|` or `` ` `` | `odd` |"))
  assert.match(document, /## Without default keys.*`export`/s)
})

/** The examples of a document that are TOML. */
function examplesOf(document: string): string[] {
  return [...document.matchAll(/```toml\n(.*?)```/gs)].map(([, example]) => example ?? "")
}

/** The settings of an example, which the app must accept without a problem. */
function settingsOf(t: TestContext, example: string): Settings {
  const user = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(user, { recursive: true, force: true }))
  writeFileSync(join(user, settingsFileName), example)
  const services = createFakeServices()
  services.config.loadedSettings = loadSettings({ user, repo: undefined })
  assert.deepEqual(openUiTest({ services }).app.problems, [])
  return services.config.loadedSettings.value
}

test("the example of the keys document has no mistake", (t) => {
  const [example = ""] = examplesOf(keysDocument(registeredActions(), []))
  assert.equal(settingsOf(t, example).keys.length, 4)
})

test("the examples of the configuration document have no mistake", (t) => {
  const [defaults = "", colors = ""] = examplesOf(configDocument())
  assert.match(defaults, /mouse = true/)
  assert.deepEqual(settingsOf(t, defaults), defaultSettings)
  assert.equal(settingsOf(t, colors).theme.length, 3)
})

test("the layouts of the configuration document have no mistake, and start with the built-in one", (t) => {
  const example = examplesOf(configDocument())[2] ?? ""
  const { layout } = settingsOf(t, example)
  assert.deepEqual(
    layout.map(({ name }) => name),
    ["default", "focus", "review", "wide"],
  )
  assert.deepEqual(layout[0]?.layout, builtInLayout)
})

test("the configuration document lists every setting and every colour", () => {
  const document = configDocument()
  for (const { section, name, description } of settingDefinitions) {
    const row = document.split("\n").find((line) => line.startsWith(`| \`${section}.${name}\` | `))
    assert.ok(row?.includes(description), name)
  }
  assert.deepEqual([...tokenDescriptions.keys()], tokenNames)
  assert.match(document, /\| `muted` \| .* \| `#6c7189` \| `#656b82` \| `gray` \|/)
})
