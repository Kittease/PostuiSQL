// A count typed inside a sequence, from the keys to the screen.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest } from "../../../test/helpers/ui.ts"
import { focusPanel } from "../actions.ts"
import type { PanelId } from "../state.ts"

for (const [columns, rows, sidebar] of [
  [80, 24, 26],
  [160, 50, 34],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    /** The app with the focus on a panel, and the place of Results after some keys. */
    async function open(panel: PanelId) {
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      ui.update((state) => focusPanel(state, panel))
      const after = (keys: string) => {
        ui.press(...keys.split(" "))
        const results = ui.terminal.find("╭─ 6 ")
        return `${results?.x}x${results?.y}`
      }
      const status = () => ui.terminal.screen().at(-2)?.trimEnd() ?? ""
      return { after, status }
    }

    test("Ctrl+w 10 > widens the sidebar by 10 columns, as 10 Ctrl+w > does", async () => {
      const { after } = await open("schema")
      assert.equal(after("ctrl+w 1 0 >"), `${sidebar + 10}x8`)
      assert.equal(after("ctrl+w 1 0 <"), `${sidebar}x8`)
      assert.equal(after("1 0 ctrl+w >"), `${sidebar + 10}x8`)
      assert.equal(after("2 ctrl+w 5 <"), `${sidebar}x8`)
    })

    test("it works from the SQL panel, whose editor reads the keys first", async () => {
      const { after } = await open("sql")
      assert.equal(after("ctrl+w 4 +"), `${sidebar}x12`)
      assert.equal(after("2 ctrl+w 2 -"), `${sidebar}x8`)
    })

    test("the status line shows the keys in the order typed, until Escape", async () => {
      const { after, status } = await open("schema")
      after("ctrl+w 1 0")
      assert.match(status(), / {2}ctrl\+w 10$/)
      after("escape")
      assert.doesNotMatch(status(), /ctrl\+w/)
      assert.equal(after(">"), `${sidebar}x8`)
    })
  })
}
