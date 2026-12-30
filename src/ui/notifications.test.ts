import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { notify } from "./actions.ts"
import { darkTheme } from "./theme.ts"

const lines = (ui: UiTest) => ui.terminal.screen().slice(-2)
const status = (ui: UiTest) => lines(ui)[0] ?? ""
const hints = (ui: UiTest) => lines(ui)[1] ?? ""

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`two notifications queue at ${columns}x${rows}`, () => {
    const ui = openUiTest({ columns, rows })
    ui.update((state) => notify(state, "The first one."))
    ui.update((state) => notify(state, "The second one.", "success"))
    assert.match(status(ui), / {2}The first one\. \+1$/)
    assert.equal(status(ui).length, columns - 1)
    ui.advance(4000)
    assert.match(status(ui), / {2}The second one\.$/)
    // It is shown as long as if it had not waited.
    ui.advance(3999)
    assert.match(status(ui), / {2}The second one\.$/)
    ui.advance(1)
    assert.equal(status(ui).trim(), "NORMAL  not connected")
  })
}

test("each level has its colour and its duration", () => {
  for (const [level, color, duration] of [
    ["info", darkTheme.muted, 4000],
    ["success", darkTheme.success, 4000],
    ["warning", darkTheme.warning, 8000],
  ] as const) {
    const ui = openUiTest()
    ui.update((state) => notify(state, "Look here.", level))
    ui.advance(duration - 1)
    const at = ui.terminal.find("Look here.")
    assert.ok(at, level)
    assert.equal(ui.terminal.cell(at.x, at.y).fg, color)
    ui.advance(1)
    assert.equal(ui.terminal.find("Look here."), null, level)
  }
})

test("an error stays until Escape dismisses it, then the next one is shown", () => {
  const ui = openUiTest()
  ui.update((state) => {
    notify(state, "The server closed the connection.", "error")
    notify(state, "Copied.")
  })
  ui.advance(3_600_000)
  assert.match(status(ui), /The server closed the connection\. \+1$/)
  assert.match(hints(ui), /Esc dismiss/)
  ui.press("escape")
  assert.match(status(ui), / {2}Copied\.$/)
  assert.doesNotMatch(hints(ui), /dismiss/)
  ui.press("escape")
  assert.equal(status(ui).trim(), "NORMAL  not connected")
  // The time of the message that was dismissed does not count for this one.
  ui.advance(3000)
  ui.update((state) => notify(state, "Saved."))
  ui.advance(3000)
  assert.match(status(ui), /Saved\.$/)
})

test("an error does not wait behind a message, which is shown again after", () => {
  const ui = openUiTest()
  ui.update((state) => notify(state, "Copied."))
  ui.advance(3000)
  ui.update((state) => notify(state, "The first error.", "error"))
  ui.update((state) => notify(state, "The second error.", "error"))
  assert.match(status(ui), /The first error\. \+2$/)
  ui.press("escape")
  assert.match(status(ui), /The second error\. \+1$/)
  ui.press("escape")
  ui.advance(3999)
  assert.match(status(ui), / {2}Copied\.$/)
  ui.advance(1)
  assert.doesNotMatch(status(ui), /Copied/)
})

test("a key does not make a message leave sooner or later", () => {
  const ui = openUiTest()
  ui.update((state) => notify(state, "Copied."))
  ui.advance(3000)
  ui.press("tab")
  ui.advance(999)
  assert.match(status(ui), /Copied\.$/)
  ui.advance(1)
  assert.doesNotMatch(status(ui), /Copied/)
})

test("a message that is already waiting last is not repeated", () => {
  const ui = openUiTest()
  ui.update((state) => {
    notify(state, "Copied.")
    notify(state, "Copied.")
    notify(state, "Copied.", "warning")
    notify(state, "Copied.")
  })
  assert.match(status(ui), /Copied\. \+2$/)
})

describe("a long message", () => {
  test("is cut before the number of those waiting", () => {
    const ui = openUiTest()
    ui.update((state) => {
      notify(state, "漢字 ".repeat(40), "error")
      notify(state, "Copied.")
    })
    assert.match(status(ui), /not connected {2}漢字.*… \+1$/)
  })
})

test("nothing is left to wait for once the app has left the screen", () => {
  const ui = openUiTest()
  ui.update((state) => notify(state, "Copied."))
  ui.app.detach()
  ui.services.clock.advance(10_000)
  assert.equal(ui.app.state.notifications.length, 1)
})

test("Escape dismisses an error from the editor in normal mode, and first leaves the others", () => {
  const ui = openUiTest()
  ui.press("g", "5", "i")
  ui.update((state) => notify(state, "The server closed the connection.", "error"))
  ui.press("escape")
  assert.equal(ui.app.state.mode, "normal")
  assert.equal(ui.app.state.notifications.length, 1)
  ui.press("escape")
  assert.deepEqual(ui.app.state.notifications, [])
})
