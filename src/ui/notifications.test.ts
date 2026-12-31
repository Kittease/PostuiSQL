import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { widthOf } from "tui"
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

describe("a message that does not fit in the status line", () => {
  const long =
    "top-customers.sql is saved in the repository (…/shop/.postuisql). Commit it to share it with your team."
  /** The rows between the panels and the status line. */
  const above = (ui: UiTest) => {
    const rows = ui.terminal.screen()
    return rows.slice(rows.findLastIndex((row) => row.includes("╯")) + 1, -2)
  }

  test("is whole above the status line, in rows that the panels give, then give back", () => {
    const ui = openUiTest()
    const before = ui.screen()
    ui.update((state) => notify(state, long, "warning"))
    assert.deepEqual(above(ui), [
      " top-customers.sql is saved in the repository (…/shop/.postuisql). Commit it to",
      " share it with your team.",
    ])
    assert.equal(status(ui).trim(), "NORMAL  not connected")
    assert.equal(hints(ui), before.split("\n").at(-1))
    const at = ui.terminal.find("share it")
    assert.ok(at)
    assert.equal(ui.terminal.cell(at.x, at.y).fg, darkTheme.warning)
    // Its time is the one of any warning.
    ui.advance(7999)
    assert.equal(above(ui).length, 2)
    ui.advance(1)
    assert.equal(ui.screen(), before)
  })

  test("stays in the status line at 160x50, where it fits", () => {
    const ui = openUiTest({ columns: 160, rows: 50 })
    ui.update((state) => notify(state, long))
    assert.deepEqual(above(ui), [])
    assert.ok(status(ui).endsWith(`  ${long}`))
  })

  test("has rows of its own from the first column that is missing", () => {
    // The mode, the name and the spaces around them take 24 of the 78 columns.
    for (const [length, rows] of [
      [54, 0],
      [55, 1],
      [78, 1],
      [79, 2],
    ] as const) {
      const ui = openUiTest()
      ui.update((state) =>
        notify(
          state,
          "word "
            .repeat(20)
            .slice(0, length - 1)
            .concat("."),
        ),
      )
      assert.equal(above(ui).length, rows, String(length))
    }
  })

  test("is followed by the number of those waiting", () => {
    const ui = openUiTest()
    ui.update((state) => {
      notify(state, "漢字 ".repeat(20), "error")
      notify(state, "Copied.")
    })
    assert.equal(above(ui).length, 2)
    assert.match(above(ui).at(-1) ?? "", /漢字 \+1$/)
    ui.press("escape")
    assert.deepEqual(above(ui), [])
    assert.match(status(ui), / {2}Copied\.$/)
  })

  test("keeps its own lines", () => {
    const ui = openUiTest()
    ui.update((state) => notify(state, "One.\nTwo.", "error"))
    assert.deepEqual(above(ui), [" One.", " Two."])
  })

  test("leaves the panels most of the screen, and says where the rest is", () => {
    for (const [columns, rows, most] of [
      [160, 50, 5],
      [80, 24, 5],
      [60, 16, 2],
    ] as const) {
      const ui = openUiTest({ columns, rows })
      ui.update((state) => notify(state, "too long ".repeat(200), "error"))
      const shown = above(ui)
      assert.equal(shown.length, most)
      assert.match(shown.at(-1) ?? "", /^ .*too long.*… {2}:messages shows the rest$/)
      assert.ok(shown.every((row) => widthOf(row) < columns))
      ui.terminal.resize(59, 16)
      assert.match(ui.screen(), /PostuiSQL needs a terminal/)
    }
  })

  test("is not covered by what is over the panels, which still scrolls to its end", () => {
    const ui = openUiTest()
    ui.update((state) => notify(state, long, "error"))
    ui.press("?", "G")
    const last = / (\d+)-(\d+) of (\d+) /.exec(ui.screen())
    assert.ok(last)
    assert.equal(last[2], last[3])
    assert.equal(above(ui).length, 2)
    ui.press("k")
    assert.match(ui.screen(), new RegExp(` ${Number(last[1]) - 1}-${Number(last[2]) - 1} of `))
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
