import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { themeNames } from "../core/index.ts"
import { notify } from "./actions.ts"
import { themes } from "./theme.ts"

function run(ui: UiTest, line: string): void {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
}

const status = (ui: UiTest) => ui.terminal.screen().at(-2) ?? ""

describe("leaving", () => {
  /** An app with changes that were not applied, which `:q` must not lose. */
  function openGuarded(): UiTest {
    const ui = openUiTest()
    ui.app.guardQuit(() => {
      notify(ui.app.state, "2 changes are not applied.", "warning")
      return false
    })
    return ui
  }

  for (const name of ["q", "quit"]) {
    test(`:${name} leaves, unless a guard refuses`, () => {
      const free = openUiTest()
      run(free, name)
      assert.equal(free.stops(), 1)
      const ui = openGuarded()
      run(ui, name)
      assert.equal(ui.stops(), 0)
      assert.match(status(ui), /^ +NORMAL .*2 changes are not applied\.$/)
    })

    test(`:${name}! leaves without asking the guards`, () => {
      const ui = openGuarded()
      run(ui, `${name}!`)
      assert.equal(ui.stops(), 1)
      assert.deepEqual(ui.app.state.notifications, [])
    })
  }
})

for (const name of ["help", "h"]) {
  test(`:${name} opens the help, as ? does`, () => {
    const ui = openUiTest()
    ui.press("?")
    const help = ui.screen()
    ui.press("escape")
    run(ui, name)
    assert.equal(ui.screen(), help)
    ui.press("escape")
    assert.equal(ui.app.state.help, null)
  })
}

describe(":theme", () => {
  test("draws everything in the colours of the theme", () => {
    const ui = openUiTest()
    for (const name of [...themeNames].reverse()) {
      run(ui, `theme ${name}`)
      assert.equal(ui.terminal.cell(0, 23).bg ?? "default", themes[name].background, name)
    }
    assert.deepEqual(ui.app.state.notifications, [])
  })

  test("names the themes when there is none of that name, and keeps the one in use", () => {
    const ui = openUiTest()
    run(ui, "theme blue")
    const message =
      'There is no theme "blue". Choose one of: onedark_deep, onedark_light, dark, light, terminal.'
    assert.equal(ui.app.state.notifications.at(0)?.message, message)
    assert.equal(ui.app.state.theme.background, themes.onedark_deep.background)
  })
})
