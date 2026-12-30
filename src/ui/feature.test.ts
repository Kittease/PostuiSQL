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

test("a feature takes what is typed in its own mode, except the keys that are bound", () => {
  let typed = ""
  const field: Feature = {
    focus: () => ({ component: "field", modal: true }),
    mode: () => "insert",
    type: (_app, key) => {
      typed += key.name === "paste" ? `<${key.text}>` : key.text
      return true
    },
  }
  const clear: Action = {
    id: "field.clear",
    description: "clear the field",
    bindings: [{ context: "component:field", keys: "enter", modes: ["insert"] }],
    run: () => {
      typed += "!"
    },
  }
  const ui = openUiTest({ features: [field], actions: () => [clear] })
  assert.match(ui.screen(), / INSERT /)
  ui.press("q", "1", "?")
  ui.terminal.input("\x1b[200~a b\x1b[201~")
  ui.press("enter")
  assert.equal(typed, "q1?<a b>!")
  assert.equal(ui.stops(), 0)
  // The help is in front of it: it gets the keys, in the mode of the app.
  ui.update((state) => {
    state.help = { offset: 0 }
  })
  assert.doesNotMatch(ui.screen(), / INSERT /)
  ui.press("x")
  assert.equal(typed, "q1?<a b>!")
})
