// The settings of a real config.toml, from the file to the screen, and those changed by `:set`.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, type TestContext, test } from "node:test"
import { fakeTerminal } from "../../test/helpers/fake-terminal.ts"
import { openUiTest, shownTheme, type UiTest, type UiTestOptions } from "../../test/helpers/ui.ts"
import { loadSettings, settingsFileName } from "../config/settings.ts"
import { createFakeServices } from "../core/fakes/index.ts"
import { settingDefinitions, themeNames } from "../core/index.ts"
import { notify } from "./actions.ts"
import { terminalOptions } from "./app.ts"
import { openSample } from "./demo.ts"
import { openTerminal } from "./terminal.ts"
import { formatColor, parseColor, themes } from "./theme.ts"
import { tokenNames } from "./theme-settings.ts"

/** Opens the app with this content in the user's `config.toml`, and in the one of a repository. */
function openWith(t: TestContext, toml: string, options: UiTestOptions = {}, repository = "") {
  const root = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const [user, repo] = [join(root, "user"), join(root, "repository")]
  for (const [directory, content] of [
    [user, toml],
    [repo, repository],
  ] as const) {
    mkdirSync(directory)
    writeFileSync(join(directory, settingsFileName), content)
  }
  const services = createFakeServices()
  services.config.loadedSettings = loadSettings({ user, repo })
  const ui = openUiTest({ ...options, services })
  return { ui, services, userFile: join(user, settingsFileName) }
}

/** Shows the rows of the sample table, whose NULLs are visible. */
async function openRows(ui: UiTest): Promise<void> {
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
}

function run(ui: UiTest, line: string): void {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
}

/** The last message, which is not always the one on the screen. */
const message = (ui: UiTest) => {
  const { notifications, notified } = ui.app.state
  return notifications.find(({ id }) => id === notified)
}

function cellAt(ui: UiTest, text: string) {
  const at = ui.terminal.find(text)
  assert.ok(at, `${text} is not on the screen`)
  return ui.terminal.cell(at.x, at.y)
}

const status = (ui: UiTest) => ui.terminal.screen().at(-2)?.trim() ?? ""

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("[theme] changes the colours that are drawn, and only those", (t) => {
      const toml = '[theme]\nbackground = "#010203"\nfocus = "bright-red"\nborder = "208"\n'
      const { ui } = openWith(t, toml, { columns, rows })
      assert.deepEqual(ui.app.problems, [])
      // The panel with the focus, then one without it.
      assert.deepEqual([cellAt(ui, "╭").fg, cellAt(ui, "╭").bg], [9, "#010203"])
      assert.equal(cellAt(ui, "╭─ 2 ").fg, 208)
      assert.equal(ui.terminal.cell(columns - 1, rows - 1).bg, "#010203")
      const plain = openUiTest({ columns, rows })
      assert.equal(cellAt(ui, "not connected").fg, cellAt(plain, "not connected").fg)
      assert.equal(ui.screen(), plain.screen())
    })

    test("a wrong colour is reported and the token keeps its colour", (t) => {
      const toml = '[theme]\nborder = "mauve"\nbordr = "red"\nfocus = "red"\n'
      const { ui, userFile } = openWith(t, toml, { columns, rows })
      assert.equal(cellAt(ui, "╭─ 2 ").fg, shownTheme.border)
      assert.equal(cellAt(ui, "╭").fg, 1)
      assert.match(status(ui), /2 problems in config\.toml\. Quit to read them\.$/)
      assert.deepEqual(ui.app.problems, [
        {
          file: userFile,
          line: null,
          key: "theme.border",
          message: `${userFile}: theme.border is ignored. "mauve" is not a colour. Write #rrggbb, a number from 0 to 255, default, or a name such as bright-red.`,
        },
        {
          file: userFile,
          line: null,
          key: "theme.bordr",
          message: `${userFile}: theme.bordr is ignored. There is no colour named "bordr". docs/config.md lists them.`,
        },
      ])
    })

    test("null_text is what the grid shows for NULL, and :set changes it at once", async (t) => {
      const { ui } = openWith(t, '[ui]\nnull_text = "(none)"\n', { columns, rows })
      await openRows(ui)
      ui.press("$")
      await ui.settle()
      assert.match(ui.screen(), /\(none\)/)
      assert.doesNotMatch(ui.screen(), /NULL/)
      run(ui, "set ui.null_text ∅")
      assert.match(ui.screen(), /∅ /)
      assert.doesNotMatch(ui.screen(), /\(none\)/)
    })
  })
}

test("[ui] theme is the theme at start, unless --theme names another one", (t) => {
  const toml = '[ui]\ntheme = "light"\n[theme]\nfocus = "red"\n'
  const { ui } = openWith(t, toml)
  assert.equal(ui.terminal.cell(0, 23).bg, themes.light.background)
  assert.equal(cellAt(ui, "╭").fg, 1)
  const { ui: chosen } = openWith(t, toml, { theme: "dark" })
  assert.equal(chosen.terminal.cell(0, 23).bg, themes.dark.background)
  assert.equal(cellAt(chosen, "╭").fg, 1)
})

test("every built-in theme can be named in config.toml, with --theme, :theme and :set", (t) => {
  const plain = openUiTest()
  assert.deepEqual(plain.app.state.theme, themes.onedark_deep)
  for (const name of themeNames) {
    const { ui } = openWith(t, `[ui]\ntheme = "${name}"\n`)
    assert.deepEqual(ui.app.problems, [])
    const { app } = openUiTest({ theme: name })
    assert.deepEqual([ui.app.state.theme, app.state.theme], [themes[name], themes[name]])
    for (const line of [`theme ${name}`, `set ui.theme ${name}`]) {
      const changed = openUiTest({ theme: name === "light" ? "dark" : "light" })
      run(changed, line)
      assert.deepEqual(changed.app.state.theme, themes[name], line)
    }
  }
})

test("a repository replaces the colours of the user one by one", (t) => {
  const user = '[theme]\nfocus = "red"\nborder = "green"\n'
  const { ui } = openWith(t, user, {}, '[theme]\nborder = "blue"\n')
  assert.deepEqual([cellAt(ui, "╭").fg, cellAt(ui, "╭─ 2 ").fg], [1, 4])
})

test(":theme shows another theme with the colours of [theme], and saves nothing", (t) => {
  const { ui, services } = openWith(t, '[theme]\nfocus = "red"\n')
  const saved = services.config.loadedSettings.value
  run(ui, "theme light")
  assert.equal(ui.terminal.cell(0, 23).bg, themes.light.background)
  assert.equal(cellAt(ui, "╭").fg, 1)
  assert.equal(ui.app.state.settings.ui.theme, "light")
  assert.equal(saved.ui.theme, "onedark_deep")
})

test("window_size is how many rows are read at a time", async (t) => {
  const { ui, services } = openWith(t, "[grid]\nwindow_size = 7\n")
  const limits: number[] = []
  const open = services.data.open.bind(services.data)
  services.data.open = async (...given) => {
    const source = await open(...given)
    const fetch = source.fetch.bind(source)
    source.fetch = (offset, limit, options) => {
      limits.push(limit)
      return fetch(offset, limit, options)
    }
    return source
  }
  await openRows(ui)
  assert.deepEqual([...new Set(limits)], [7])
  limits.length = 0
  run(ui, "set grid.window_size 30")
  await openRows(ui)
  assert.deepEqual([...new Set(limits)], [30])
})

describe("the mouse", () => {
  test("is taken unless the settings say no, and :set changes it at once", (t) => {
    const on = openUiTest()
    assert.equal(on.terminal.frame.mouse, true)
    const { ui } = openWith(t, "[ui]\nmouse = false\n")
    assert.equal(ui.terminal.frame.mouse, false)
    run(ui, "set ui.mouse true")
    assert.equal(ui.terminal.frame.mouse, true)
    run(ui, "set ui.mouse false")
    assert.equal(ui.terminal.frame.mouse, false)
  })

  for (const taken of [true, false]) {
    const name = taken
      ? "asked of the terminal"
      : "not asked of the terminal when the settings say no"
    test(`is ${name}`, async (t) => {
      const { ui } = openWith(t, `[ui]\nmouse = ${taken}\n`)
      const { input, output, take } = fakeTerminal()
      const session = openTerminal(terminalOptions(ui.app, input, output, "truecolor"))
      ui.update((state) => notify(state, "Drawn again"))
      session.redraw()
      await new Promise((resolve) => setImmediate(resolve))
      const written = take()
      session.stop()
      await session.done()
      assert.ok(written.includes("\x1b[?1049h"))
      // Clicks and the wheel, never the moves.
      assert.equal(written.includes("\x1b[?1000h"), taken)
      assert.doesNotMatch(written, /\?100[23]h/)
    })
  }

  test("does nothing when it is off, whatever the terminal sends", async (t) => {
    const { ui } = openWith(t, "[ui]\nmouse = false\n")
    await openRows(ui)
    const before = ui.screen()
    for (const y of [1, 5, 12, 15]) {
      ui.terminal.click(40, y)
      ui.terminal.click(5, y)
      ui.terminal.wheel(40, y, "down")
    }
    assert.equal(ui.screen(), before)
  })
})

describe(":set", () => {
  test("changes a setting until the app closes, and says so", () => {
    const ui = openUiTest()
    for (const [line, said] of [
      ["ui.mouse false", "ui.mouse is false until you quit."],
      ["ui.theme light", "ui.theme is light until you quit."],
      ["ui.glyphs ascii", "ui.glyphs is ascii until you quit."],
      ['ui.null_text ""', "ui.null_text is empty until you quit."],
      ["ui.null_text a  b", "ui.null_text is a  b until you quit."],
      ["ui.null_text '1'", "ui.null_text is 1 until you quit."],
      ["ui.null_text 2", "ui.null_text is 2 until you quit."],
      ["editor.command code --wait", "editor.command is code --wait until you quit."],
      ["editor.auto_pairs false", "editor.auto_pairs is false until you quit."],
      ["grid.window_size 50", "grid.window_size is 50 until you quit."],
    ] as const) {
      run(ui, `set ${line}`)
      assert.deepEqual([message(ui)?.message, message(ui)?.level], [said, "success"])
    }
    assert.deepEqual(ui.app.state.settings, {
      ui: { mouse: false, theme: "light", glyphs: "ascii", nullText: "2" },
      theme: [],
      keys: [],
      editor: { command: "code --wait", autoPairs: false },
      grid: { windowSize: 50 },
      layout: { main: "stacked" },
    })
    assert.equal(ui.terminal.cell(0, 23).bg, themes.light.background)
    assert.equal(ui.services.config.loadedSettings.value.ui.theme, "onedark_deep")
  })

  test("changes one colour, which stays with another theme", () => {
    const ui = openUiTest()
    run(ui, "set theme.focus #ABCDEF")
    assert.equal(cellAt(ui, "╭").fg, "#abcdef")
    run(ui, "theme light")
    assert.equal(cellAt(ui, "╭").fg, "#abcdef")
    run(ui, 'set theme.focus "red"')
    assert.equal(cellAt(ui, "╭").fg, 1)
    assert.equal(ui.app.state.settings.theme.length, 1)
  })

  test("shows a setting when no value follows", () => {
    const ui = openUiTest()
    for (const [key, said] of [
      ["ui.mouse", "ui.mouse is true. Type :set ui.mouse <value> to change it."],
      ["editor.command", "editor.command is not set. Type :set editor.command <value>"],
      ["theme.muted", "theme.muted is #6c7d9c. Type :set theme.muted <colour> to change it."],
    ] as const) {
      run(ui, `set ${key}`)
      assert.ok(message(ui)?.message.startsWith(said), message(ui)?.message)
    }
  })

  test("refuses what is wrong, says why, and changes nothing", () => {
    for (const [line, said] of [
      ["ui.mouse yes", "ui.mouse must be true or false."],
      [
        "ui.theme blue",
        "ui.theme must be onedark_deep, onedark_light, catppuccin_latte, catppuccin_mocha, dracula, gruvbox_dark, gruvbox_light, nord, rose_pine, solarized_dark, solarized_light, tokyo_night, dark, light or terminal.",
      ],
      ["editor.command ''", "editor.command must be a command."],
      ["grid.window_size 0", "grid.window_size must be a whole number from 1 to 10000."],
      ["grid.window_size many", "grid.window_size must be a whole number from 1 to 10000."],
      [
        "mouse true",
        'There is no setting "mouse". Choose one of: ui.mouse, ui.theme, ui.glyphs, ui.null_text, editor.command, editor.auto_pairs, grid.window_size, layout.main, theme.<token>.',
      ],
      ["theme.mutd red", 'There is no colour named "mutd". docs/config.md lists them.'],
      ["theme.mutd", 'There is no colour named "mutd". docs/config.md lists them.'],
      [
        "theme.muted mauve",
        '"mauve" is not a colour. Write #rrggbb, a number from 0 to 255, default, or a name such as bright-red.',
      ],
      ["keys.app.quit Q", "Keys are read when PostuiSQL opens. Change them in config.toml."],
    ] as const) {
      const ui = openUiTest()
      const { settings, theme } = ui.app.state
      run(ui, `set ${line}`)
      assert.deepEqual([message(ui)?.message, message(ui)?.level], [said, "error"])
      assert.deepEqual([ui.app.state.settings, ui.app.state.theme], [settings, theme])
    }
  })

  test("shows the value in force of every setting", () => {
    const ui = openUiTest()
    for (const { section, name } of settingDefinitions) {
      run(ui, `set ${section}.${name}`)
      assert.equal(message(ui)?.level, "info", name)
    }
  })
})

test("colours are read as they are written", () => {
  for (const [text, color] of [
    ["#ABCDEF", "#abcdef"],
    [" red ", 1],
    ["Bright-White", 15],
    ["gray", 8],
    ["grey", 8],
    ["bright-black", 8],
    ["0", 0],
    ["255", 255],
    ["default", "default"],
  ] as const) {
    assert.equal(parseColor(text), color, text)
  }
  for (const text of ["", "#abc", "#12345g", "256", "-1", "1.5", "bright", "reds"]) {
    assert.equal(parseColor(text), undefined, text)
  }
  for (const color of ["#abcdef", "default", 0, 8, 15, 16, 255] as const) {
    assert.equal(parseColor(formatColor(color)), color)
  }
})

test("every colour of a theme has a name in the settings", () => {
  const { series, syntax, ...others } = themes.dark
  const names = [
    ...Object.keys(others).map((name) =>
      name.replace(/[A-Z]/, (letter) => `_${letter.toLowerCase()}`),
    ),
    ...series.map((_, index) => `series.${index + 1}`),
    ...Object.keys(syntax).map((name) => `syntax.${name}`),
  ]
  assert.deepEqual([...tokenNames].sort(), names.sort())
})
