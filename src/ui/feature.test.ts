// What a feature can add to the shell from its own file.
import assert from "node:assert/strict"
import { test } from "node:test"
import { openUiTest } from "../../test/helpers/ui.ts"
import { put } from "./draw.ts"
import type { Action } from "./keymap/keymap.ts"
import type { Feature } from "./panel.ts"

test("a feature starts, draws over the panels, takes the keys and stops with the app", () => {
  let open = false
  const calls: string[] = []
  const below: Feature = { draw: (screen) => void put(screen, 0, 0, "below") }
  const menu: Feature = {
    start: ({ state }) => calls.push(`start on ${state.focus}`),
    stop: () => calls.push("stop"),
    draw: (screen) => {
      if (open) {
        put(screen, 0, 0, "menu!")
      }
    },
    focus: () => (open ? { component: "menu", modal: true } : null),
  }
  const close: Action = {
    id: "menu.close",
    description: "close the menu",
    hint: { label: "close the menu" },
    bindings: [{ context: "component:menu", keys: "x" }],
    run: () => {
      open = false
    },
  }
  const ui = openUiTest({ features: [below, menu], actions: () => [close] })
  assert.deepEqual(calls, ["start on profiles"])
  assert.match(ui.screen(), /^below/)

  ui.update(() => {
    open = true
  })
  assert.match(ui.screen(), /^menu!/)
  assert.match(ui.screen(), /x close the menu$/)
  ui.press("q", "tab")
  assert.equal(ui.stops(), 0)
  assert.equal(ui.app.state.focus, "profiles")
  ui.press("x")
  assert.match(ui.screen(), /^below/)
  ui.press("tab")
  assert.equal(ui.app.state.focus, "schema")

  ui.app.detach()
  assert.deepEqual(calls, ["start on profiles", "stop"])
})
