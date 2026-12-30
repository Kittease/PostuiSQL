// The [keys] section of a real config.toml, from the file to the screen.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, type TestContext, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { loadSettings, settingsFileName } from "../config/settings.ts"
import { createFakeServices } from "../core/fakes/index.ts"

/** Opens the app with this content in the user's `config.toml`. */
function openWith(t: TestContext, toml: string, size: { columns?: number; rows?: number } = {}) {
  const user = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(user, { recursive: true, force: true }))
  writeFileSync(join(user, settingsFileName), toml)
  const services = createFakeServices()
  services.config.loadedSettings = loadSettings({ user, repo: undefined })
  let deleted = 0
  const ui = openUiTest({
    ...size,
    services,
    // Stands in for the action of the grid until there is one: replace it then.
    actions: () => [
      {
        id: "grid.delete-row",
        description: "delete the row",
        hint: { label: "delete" },
        bindings: [{ context: "panel:results", keys: "dd" }],
        run: () => {
          deleted++
        },
      },
    ],
  })
  return { ui, deleted: () => deleted }
}

const lineOf = (ui: UiTest, fromEnd: number) => ui.terminal.screen().at(-fromEnd)?.trim() ?? ""
const hints = (ui: UiTest) => lineOf(ui, 1)
const status = (ui: UiTest) => lineOf(ui, 2)

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("grid.delete-row moves from dd to x, in the hints and the help too", (t) => {
      const { ui, deleted } = openWith(t, '[keys]\ngrid.delete-row = "x"\n', { columns, rows })
      assert.equal(status(ui), "NORMAL  not connected")
      ui.press("g", "6")
      assert.match(hints(ui), /^x delete · /)
      ui.press("d", "d")
      assert.equal(deleted(), 0)
      ui.press("x")
      assert.equal(deleted(), 1)
      ui.press("?")
      assert.match(ui.screen(), /│ +x +delete the row/)
      assert.doesNotMatch(ui.screen(), /│ +dd /)
    })

    test("mistakes are announced when the app opens, and the default keys stay", (t) => {
      const toml = '[keys]\ngrid.delete-row = "q"\n"app.quit" = "g"\npanel.zom = "Z"\n'
      const { ui, deleted } = openWith(t, toml, { columns, rows })
      assert.match(status(ui), /2 problems in config\.toml\. Quit to read them\.$/)
      assert.deepEqual(
        ui.app.problems.map((problem) => problem.key),
        ["keys.panel.zom", "keys.app.quit"],
      )
      ui.press("g", "6", "q")
      assert.equal(deleted(), 1)
      assert.equal(ui.stops(), 0)
      ui.press("g", "1", "q")
      assert.equal(ui.stops(), 1)
    })
  })
}

test("one problem of another section is announced too", (t) => {
  const { ui } = openWith(t, "[ui]\nmouse = 3\n")
  assert.match(status(ui), /1 problem in config\.toml\. Quit to read it\.$/)
  assert.match(ui.app.problems[0]?.message ?? "", /ui\.mouse must be true or false/)
})

test("a remapped action keeps its place in the hints, and an unbound one leaves them", (t) => {
  const { ui } = openWith(t, '[keys]\npanel.next = "n"\npanel.zoom = []\n')
  ui.press("g", "6")
  assert.equal(hints(ui), "dd delete · [ ] tabs · n next panel · q quit · ? help")
  ui.press("tab", "+")
  assert.equal(ui.app.state.focus, "results")
  assert.equal(ui.app.state.zoomed, false)
  ui.press("?", "G")
  assert.match(ui.screen(), /Without keys/)
})

test("keys for one panel only work there", (t) => {
  const { ui } = openWith(t, '[keys."panel:sql"]\napp.quit = "Q"\n')
  ui.press("Q")
  assert.equal(ui.stops(), 0)
  ui.press("g", "5", "Q")
  assert.equal(ui.stops(), 1)
})
