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

test("a feature follows a workspace from before the start to after the stop", () => {
  const calls: string[] = []
  const follower: Feature = {
    start: () => calls.push("start"),
    stop: () => calls.push("stop"),
    open: () => calls.push("open"),
    close: () => calls.push("close"),
  }
  const ui = openUiTest({ features: [follower] })
  assert.deepEqual(calls, ["open", "start"])
  ui.app.detach()
  assert.deepEqual(calls, ["open", "start", "stop", "close"])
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
    state.help = { offset: 0, ignored: "", query: "", left: 0 }
  })
  assert.doesNotMatch(ui.screen(), / INSERT /)
  ui.press("x")
  assert.equal(typed, "q1?<a b>!")
})

test("a component of a feature reads each key first, and gives back those it does not use", () => {
  let read = ""
  let open = true
  const pad: Feature = {
    focus: () => (open ? { component: "pad", modal: true } : null),
    input: {
      handle: (_app, key) => {
        read += key.text
        return key.text === "x" || key.text === "q" ? [key] : []
      },
      pending: () => read.slice(-1),
      prompt: () => (read.endsWith("/") ? "/abc" : null),
    },
  }
  const close: Action = {
    id: "pad.close",
    description: "close the pad",
    bindings: [{ context: "component:pad", keys: "x" }],
    run: () => {
      open = false
    },
  }
  const ui = openUiTest({ features: [pad], actions: () => [close] })
  ui.press("j", "?", "q")
  assert.equal(read, "j?q")
  assert.equal(ui.stops(), 0)
  assert.equal(ui.app.state.help, null)
  assert.match(ui.terminal.screen().at(-2) ?? "", / q$/)
  ui.press("/")
  assert.match(ui.terminal.screen().at(-1) ?? "", /^ \/abc$/)
  ui.press("x")
  assert.equal(open, false)
  // The panel has its keys again.
  ui.press("tab")
  assert.equal(read, "j?q/x")
  assert.equal(ui.app.state.focus, "schema")
})
