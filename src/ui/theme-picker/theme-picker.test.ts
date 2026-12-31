import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest, type UiTestOptions } from "../../../test/helpers/ui.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import { defaultSettings, type ThemeName, themeNames } from "../../core/index.ts"
import { notify } from "../actions.ts"
import { openSample } from "../demo.ts"
import { colorsOf, themes } from "../theme.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

/** An app with rows, whose colours can be compared. */
async function openRows(options: UiTestOptions = {}): Promise<UiTest> {
  const ui = openUiTest(options)
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  return ui
}

function command(ui: UiTest, line: string): void {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
}

const nameOf = (ui: UiTest): ThemeName => ui.app.state.settings.ui.theme

function cellsOf({ terminal }: UiTest) {
  const { columns, rows } = terminal.frame.rect
  return Array.from({ length: columns * rows }, (_, index) =>
    terminal.cell(index % columns, Math.floor(index / columns)),
  )
}

/** Where the name of a theme is in the picker. */
function placeOf(ui: UiTest, name: ThemeName) {
  const { x = 0, y = 0 } = ui.terminal.find("─ Theme ─") ?? {}
  const lines = ui.terminal.screen()
  const row = lines.findIndex((line, at) => at > y && line.slice(x).includes(` ${name} `))
  assert.ok(row > 0, `${name} is not in view`)
  return { x: x + 6, y: row }
}

const second = themeNames[1] ?? "dark"
const third = themeNames[2] ?? "dark"

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test(":theme and the action open the list on the theme in use, in a corner", async () => {
      const services = createFakeServices()
      const bound = { context: "global", action: "theme.choose", keys: ["T"], file: "config" }
      services.config.loadedSettings = {
        value: { ...defaultSettings, keys: [bound] },
        problems: [],
      }
      const ui = await openRows({ columns, rows, theme: second, services })
      const before = ui.terminal.screen()
      command(ui, "theme")
      const shown = ui.screen()
      assert.match(shown, new RegExp(`› ● ${second} +Abc ■ ■ ■ ■ ■`))
      assert.match(shown, /j k preview · Enter keep · Esc go back/)
      const covered = ui.terminal.screen().filter((line, row) => line !== before[row]).length
      assert.ok(covered <= rows / 3 + 5, `${covered} rows are covered`)
      ui.press("escape")
      ui.press("T")
      assert.equal(ui.screen(), shown)
    })

    test("each move draws the whole app in the theme under the cursor", async () => {
      const ui = await openRows({ columns, rows, theme: themeNames[0] })
      command(ui, "theme")
      for (const name of themeNames) {
        assert.equal(nameOf(ui), name)
        // As if the app had started there, but for the mark of the theme in use.
        const fresh = await openRows({ columns, rows, theme: name })
        command(fresh, "theme")
        const [found, expected] = [cellsOf(ui), cellsOf(fresh)]
        for (const [index, cell] of found.entries()) {
          const other = expected[index]
          if (cell.text === other?.text) {
            assert.deepEqual(cell, other, `${name}: cell ${index}`)
          }
        }
        ui.press("j")
      }
      assert.equal(nameOf(ui), themeNames.at(-1))
      ui.press("up")
      assert.equal(nameOf(ui), themeNames.at(-2))
      ui.press("g", "g")
      assert.equal(nameOf(ui), themeNames[0])
      ui.press("down", "k", "2", "j")
      assert.equal(nameOf(ui), third)
      ui.press("G")
      assert.equal(nameOf(ui), themeNames.at(-1))
      assert.deepEqual(ui.app.state.notifications, [])
    })

    test("Enter keeps the theme and says how to have it the next time", async () => {
      const ui = await openRows({ columns, rows, theme: themeNames[0] })
      command(ui, "theme")
      ui.press("j", "enter")
      assert.equal(ui.app.state.themePicker, null)
      assert.doesNotMatch(ui.screen(), /─ Theme ─/)
      assert.equal(ui.terminal.cell(0, rows - 1).bg, themes[second].background)
      assert.deepEqual(
        ui.app.state.notifications.map(({ message }) => message),
        [`Write theme = "${second}" under [ui] in config.toml to keep it.`],
      )
      // The part to copy is not cut.
      assert.ok(ui.screen().includes(`theme = "${second}"`))
      assert.equal(ui.services.config.loadedSettings.value.ui.theme, defaultSettings.ui.theme)
    })

    test("Esc, q and Ctrl+c put back the theme there was, exactly", async () => {
      const services = createFakeServices()
      services.config.loadedSettings = {
        value: { ...defaultSettings, theme: [{ token: "border", color: "red", file: "config" }] },
        problems: [],
      }
      const ui = await openRows({ columns, rows, theme: third, services })
      command(ui, "set theme.focus #123456")
      ui.advance(60_000)
      ui.advance(60_000)
      const { settings, theme } = structuredClone({
        settings: ui.app.state.settings,
        theme: ui.app.state.theme,
      })
      const before = cellsOf(ui)
      for (const key of ["escape", "q", "ctrl+c"]) {
        command(ui, "theme")
        ui.press("j", "j", "k", "G")
        assert.notEqual(nameOf(ui), third)
        ui.press(key)
        assert.deepEqual(ui.app.state.settings, settings)
        assert.deepEqual(ui.app.state.theme, theme)
        assert.deepEqual(cellsOf(ui), before, key)
      }
      assert.deepEqual(ui.app.state.notifications, [])
      assert.equal(ui.stops(), 0)
    })

    test("a click and the wheel move to a theme, and a double click keeps it", async () => {
      const ui = await openRows({ columns, rows, theme: themeNames[0] })
      const { focus } = ui.app.state
      command(ui, "theme")
      const { x, y } = placeOf(ui, third)
      ui.terminal.click(x, y)
      assert.equal(nameOf(ui), third)
      ui.terminal.wheel(x, y, "up")
      assert.equal(nameOf(ui), second)
      ui.terminal.wheel(2, 2, "down")
      assert.equal(nameOf(ui), third)
      for (const [column, row] of [
        [2, 2],
        [x, y + rows],
        [x - 6, y],
      ] as const) {
        ui.terminal.click(column, row)
      }
      assert.deepEqual([nameOf(ui), ui.app.state.focus], [third, focus])
      ui.advance(1000)
      ui.terminal.click(x, y)
      ui.advance(1000)
      ui.terminal.click(x, y)
      assert.notEqual(ui.app.state.themePicker, null)
      ui.terminal.click(x, y)
      assert.equal(ui.app.state.themePicker, null)
      assert.deepEqual([nameOf(ui), ui.app.state.focus], [third, focus])
    })

    test("the colours of [theme] stay on every theme, and the picker says so", async () => {
      const note = /│ Your \[theme\] colours stay on top\. +│/
      const plain = await openRows({ columns, rows })
      command(plain, "theme")
      assert.doesNotMatch(plain.screen(), note)

      const services = createFakeServices()
      const own = { token: "background", color: "#010203", file: "config" }
      services.config.loadedSettings = {
        value: { ...defaultSettings, theme: [own] },
        problems: [],
      }
      const ui = await openRows({ columns, rows, services })
      command(ui, "theme")
      for (const key of ["j", "j", "k"]) {
        ui.press(key)
        assert.match(ui.screen(), note)
        assert.equal(ui.terminal.cell(0, 0).bg, "#010203")
      }
    })
  })
}

test("a long message stays visible under the picker, which the mouse still finds", async () => {
  const ui = await openRows({ theme: themeNames[0] })
  ui.update((state) =>
    notify(state, `The server is gone. ${"Connect again. ".repeat(12)}`, "error"),
  )
  command(ui, "theme")
  assert.match(ui.screen(), /The server is gone\./)
  const { x, y } = placeOf(ui, third)
  ui.terminal.click(x, y)
  assert.equal(nameOf(ui), third)
  assert.match(ui.screen(), new RegExp(`› {3}${third} `))
})

test("a colour that is ignored is not said to stay", async () => {
  const services = createFakeServices()
  const wrong = { token: "background", color: "mauve", file: "config" }
  services.config.loadedSettings = {
    value: { ...defaultSettings, theme: [wrong] },
    problems: [],
  }
  const ui = await openRows({ services })
  command(ui, "theme")
  assert.doesNotMatch(ui.screen(), /stay on top/)
})

test("each row shows colours of its own theme", async () => {
  const ui = await openRows({ columns: 160, rows: 60 })
  command(ui, "theme")
  for (const name of themeNames) {
    const { x, y } = placeOf(ui, name)
    const sample = ui.terminal.screen()[y]?.indexOf("Abc", x) ?? 0
    const theme = themes[name]
    const look = (column: number) => {
      const { fg, bg } = ui.terminal.cell(sample + column, y)
      return [fg ?? "default", bg ?? "default"]
    }
    assert.deepEqual(look(0), [theme.text, theme.background], name)
    assert.deepEqual(look(4), [theme.focus, theme.background], name)
    assert.deepEqual(look(6), [theme.series[1], theme.background], name)
  }
})

for (const colors of ["16", "none"] as const) {
  test(`the picker works in a terminal with ${colors} colours, from the terminal theme`, async () => {
    const ui = await openRows({ colors })
    assert.equal(nameOf(ui), "terminal")
    command(ui, "theme")
    assert.match(ui.screen(), /› ● terminal /)
    ui.press("k")
    assert.match(ui.screen(), new RegExp(`› {3}${themeNames.at(-2)} `))
    assert.match(ui.screen(), / {2}● terminal /)
    ui.press("escape")
    assert.deepEqual(colorsOf(ui.app.state.theme), colorsOf(themes.terminal))
    command(ui, "theme")
    ui.press("k", "enter")
    assert.equal(nameOf(ui), themeNames.at(-2))
  })
}

test("the picker fits in the smallest terminal and scrolls to the cursor", async () => {
  const ui = await openRows({ columns: 60, rows: 16, theme: themeNames[0] })
  command(ui, "theme")
  for (const name of themeNames) {
    assert.match(ui.screen(), new RegExp(`› . ${name} `))
    ui.press("j")
  }
  ui.press("enter")
  assert.equal(nameOf(ui), themeNames.at(-1))
})
