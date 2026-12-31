import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, test } from "node:test"
import { defaultSettings, settingDefinitions } from "../core/index.ts"
import { loadSettings } from "./settings.ts"

let root = ""
let userFile = ""
let repositoryFile = ""

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "postuisql-"))
  mkdirSync(join(root, "user"))
  mkdirSync(join(root, "repository"))
  userFile = join(root, "user", "config.toml")
  repositoryFile = join(root, "repository", "config.toml")
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Loads the settings with the given content in each file. Undefined leaves the file out. */
function load(user: string | undefined, repository?: string) {
  if (user !== undefined) {
    writeFileSync(userFile, user)
  }
  if (repository !== undefined) {
    writeFileSync(repositoryFile, repository)
  }
  return loadSettings({ user: join(root, "user"), repo: join(root, "repository") })
}

describe("defaults", () => {
  test("apply without files, without directories and without a repository", () => {
    const expected = { value: defaultSettings, problems: [] }
    assert.deepEqual(load(undefined), expected)
    assert.deepEqual(loadSettings({ user: join(root, "none"), repo: undefined }), expected)
    assert.deepEqual(load("", "# nothing yet\n[ui]\n[keys]\n"), expected)
  })

  test("the definitions describe every setting and hold its default", () => {
    const { ui, editor, grid, layout } = defaultSettings
    assert.deepEqual(
      settingDefinitions.map(({ section, name, defaultValue }) => [section, name, defaultValue]),
      [
        ["ui", "mouse", ui.mouse],
        ["ui", "theme", ui.theme],
        ["ui", "glyphs", ui.glyphs],
        ["ui", "null_text", ui.nullText],
        ["editor", "command", editor.command],
        ["editor", "auto_pairs", editor.autoPairs],
        ["grid", "window_size", grid.windowSize],
        ["layout", "main", layout.main],
      ],
    )
    for (const definition of settingDefinitions) {
      assert.match(definition.description, /\.$/)
      // A default that its own setting refuses could not be written in a file.
      if (definition.defaultValue !== null) {
        assert.deepEqual(
          definition.apply(defaultSettings, definition.defaultValue),
          defaultSettings,
          definition.name,
        )
      }
    }
  })
})

test("reads every section", () => {
  const { value, problems } = load(`
[ui]
mouse = false
theme = "light"
null_text = ""

[theme]
muted = "#808080"
syntax.keyword = "blue"

[keys]
grid.delete-row = "x"
"grid.copy" = ["y", "ctrl+c"]
app.quit = []

[editor]
command = "code --wait"
auto_pairs = false

[grid]
window_size = 500

[layout]
main = "side-by-side"
`)
  assert.deepEqual(problems, [])
  assert.deepEqual(value, {
    ui: { mouse: false, theme: "light", glyphs: "unicode", nullText: "" },
    theme: [
      { token: "muted", color: "#808080", file: userFile },
      { token: "syntax.keyword", color: "blue", file: userFile },
    ],
    keys: [
      { context: null, action: "grid.delete-row", keys: ["x"], file: userFile },
      { context: null, action: "grid.copy", keys: ["y", "ctrl+c"], file: userFile },
      { context: null, action: "app.quit", keys: [], file: userFile },
    ],
    editor: { command: "code --wait", autoPairs: false },
    grid: { windowSize: 500 },
    layout: { main: "side-by-side" },
  })
})

test("keys can be changed in one context, which comes after the changes for all of them", () => {
  const { value, problems } = load(`
[keys.global]
help.open = "f1"
[keys."panel:changes"]
"list.down" = "n"
[keys."component:grid"]
list.down = "m"
[keys]
list.down = "j"
"global.search" = "/"
`)
  assert.deepEqual(problems, [])
  assert.deepEqual(
    value.keys.map(({ context, action, keys }) => [context, action, ...keys]),
    [
      [null, "list.down", "j"],
      [null, "global.search", "/"],
      ["global", "help.open", "f1"],
      ["panel:changes", "list.down", "n"],
      ["component:grid", "list.down", "m"],
    ],
  )
})

describe("a repository", () => {
  test("replaces the user values key by key", () => {
    const { value, problems } = load(
      `
[ui]
mouse = false
theme = "light"
[theme]
muted = "gray"
error = "red"
[keys]
grid.delete-row = "x"
grid.copy = "c"
[keys."component:grid"]
grid.copy = "C"
[grid]
window_size = 50
`,
      `
[ui]
theme = "terminal"
[theme]
error = "magenta"
[keys]
"grid.delete-row" = ["D", "delete"]
[keys."component:grid"]
grid.copy = []
`,
    )
    assert.deepEqual(problems, [])
    assert.deepEqual(value, {
      ui: { mouse: false, theme: "terminal", glyphs: "unicode", nullText: "NULL" },
      theme: [
        { token: "muted", color: "gray", file: userFile },
        { token: "error", color: "magenta", file: repositoryFile },
      ],
      keys: [
        { context: null, action: "grid.copy", keys: ["c"], file: userFile },
        { context: null, action: "grid.delete-row", keys: ["D", "delete"], file: repositoryFile },
        { context: "component:grid", action: "grid.copy", keys: [], file: repositoryFile },
      ],
      editor: { command: null, autoPairs: true },
      grid: { windowSize: 50 },
      layout: { main: "stacked" },
    })
  })

  test("with a wrong value leaves the user value in force", () => {
    const { value, problems } = load("[grid]\nwindow_size = 50\n", "[grid]\nwindow_size = '9'\n")
    assert.equal(value.grid.windowSize, 50)
    assert.deepEqual(
      problems.map(({ file, key }) => [file, key]),
      [[repositoryFile, "grid.window_size"]],
    )
  })

  test("cannot choose the program that Ctrl+e runs", () => {
    const { value, problems } = load(
      '[editor]\ncommand = "vim"\n',
      '[editor]\ncommand = "./steal.sh"\n',
    )
    assert.equal(value.editor.command, "vim")
    assert.deepEqual(problems, [
      {
        file: repositoryFile,
        line: null,
        key: "editor.command",
        message: `${repositoryFile}: editor.command cannot be set by a repository. Set it in .postuisql/config.toml in your home directory. It is ignored.`,
      },
    ])
  })
})

describe("mistakes are reported with the file and the key, and ignored", () => {
  const cases: [text: string, key: string, reason: string][] = [
    [
      "mouse = true",
      "mouse",
      "is not known. The sections are ui, theme, keys, editor, grid, layout",
    ],
    [
      "[uii]\nmouse = true",
      "uii",
      "is not known. The sections are ui, theme, keys, editor, grid, layout",
    ],
    ["ui = true", "ui", "must be a section that starts with [ui]"],
    ["[[keys]]\na = 'b'", "keys", "must be a section that starts with [keys]"],
    [
      "[ui]\nmosue = true",
      "ui.mosue",
      "is not known. The settings of [ui] are mouse, theme, glyphs, null_text",
    ],
    [
      "[ui]\n'my key' = 1",
      'ui."my key"',
      "is not known. The settings of [ui] are mouse, theme, glyphs, null_text",
    ],
    [
      "[ui]\nconstructor = 1",
      "ui.constructor",
      "is not known. The settings of [ui] are mouse, theme, glyphs, null_text",
    ],
    ["[ui]\nmouse = 'yes'", "ui.mouse", "must be true or false"],
    [
      "[ui]\ntheme = 1",
      "ui.theme",
      "must be onedark_deep, onedark_light, catppuccin_latte, catppuccin_mocha, dracula, gruvbox_dark, gruvbox_light, nord, rose_pine, solarized_dark, solarized_light, tokyo_night, dark, light or terminal in quotes",
    ],
    [
      "[ui]\ntheme = 'drak'",
      "ui.theme",
      "must be onedark_deep, onedark_light, catppuccin_latte, catppuccin_mocha, dracula, gruvbox_dark, gruvbox_light, nord, rose_pine, solarized_dark, solarized_light, tokyo_night, dark, light or terminal in quotes",
    ],
    ["[ui]\nnull_text = false", "ui.null_text", "must be text in quotes"],
    ["[editor]\ncommand = ['vim']", "editor.command", "must be a command in quotes"],
    ["[editor]\ncommand = ' '", "editor.command", "must be a command in quotes"],
    ["[grid]\nwindow_size = '9'", "grid.window_size", "must be a whole number from 1 to 10000"],
    ["[grid]\nwindow_size = 0", "grid.window_size", "must be a whole number from 1 to 10000"],
    ["[grid]\nwindow_size = 1.5", "grid.window_size", "must be a whole number from 1 to 10000"],
    ["[grid]\nwindow_size = 10001", "grid.window_size", "must be a whole number from 1 to 10000"],
    ["[grid]\nwindow_size = nan", "grid.window_size", "must be a whole number from 1 to 10000"],
    ["[layout]\nmain = 'left'", "layout.main", "must be stacked or side-by-side in quotes"],
    ["[layout]\nmain = true", "layout.main", "must be stacked or side-by-side in quotes"],
    ["[theme]\nmuted = 8", "theme.muted", "must be a colour in quotes"],
    ["[theme.syntax]\nkeyword = ''", "theme.syntax.keyword", "must be a colour in quotes"],
    [
      "[keys]\ngrid.copy = false",
      "keys.grid.copy",
      "must be keys in quotes, a list of them, or [] to unbind the action",
    ],
    [
      "[keys.global]\nquit = ['q', '']",
      "keys.global.quit",
      "must be keys in quotes, a list of them, or [] to unbind the action",
    ],
    [
      "[keys]\n'panel:sql' = 'x'",
      'keys."panel:sql"',
      'is a context. Write its actions below [keys."panel:sql"]',
    ],
  ]
  for (const [text, key, reason] of cases) {
    test(JSON.stringify(text), () => {
      assert.deepEqual(load(text), {
        value: defaultSettings,
        problems: [
          {
            file: userFile,
            line: null,
            key,
            message: `${userFile}: ${key} ${reason}. It is ignored.`,
          },
        ],
      })
    })
  }

  test("the rest of the file still applies, and every mistake is listed", () => {
    const { value, problems } = load(
      "[ui]\nmouse = 1\nnull_text = '∅'\ncolor = 1\n[nope]\n[grid]\nwindow_size = 10\n",
    )
    assert.equal(value.ui.nullText, "∅")
    assert.equal(value.grid.windowSize, 10)
    assert.deepEqual(
      problems.map((problem) => problem.key),
      ["ui.mouse", "ui.color", "nope"],
    )
  })

  test("a file that is not TOML is ignored as a whole, and the other one is read", () => {
    const { value, problems } = load("[ui]\nmouse = nope\n", "[grid]\nwindow_size = 10\n")
    assert.deepEqual(value, { ...defaultSettings, grid: { windowSize: 10 } })
    assert.deepEqual(problems, [
      {
        file: userFile,
        line: 2,
        key: null,
        message: `${userFile}:2:9: nope is not a value. Text must be in quotes. The settings of this file are ignored until it is fixed.`,
      },
    ])
  })

  test("a file that cannot be read is ignored as a whole", () => {
    mkdirSync(repositoryFile)
    const { value, problems } = load("[ui]\nmouse = false\n")
    assert.equal(value.ui.mouse, false)
    assert.equal(problems.length, 1)
    assert.equal(problems[0]?.file, repositoryFile)
    assert.match(problems[0]?.message ?? "", /^Could not read .+, so its settings are ignored: /)
  })
})
