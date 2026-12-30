import assert from "node:assert/strict"
import { test } from "node:test"
import { focusOf, panelFocus } from "./focus.ts"
import type { Panel } from "./panel.ts"
import { createState } from "./state.ts"

const draw = () => {}
const panels: readonly Panel[] = [
  { id: "profiles", name: "Profiles", draw },
  {
    id: "results",
    name: "Results",
    component: (state) => (state.tab === "results" ? "grid" : null),
    draw,
  },
]

test("the focus is the panel, with its component when it has one", () => {
  const state = createState("dark")
  assert.deepEqual(focusOf(state, panels), { panel: "profiles" })
  state.focus = "results"
  assert.deepEqual(focusOf(state, panels), { panel: "results", component: "grid" })
  state.tab = "chart"
  assert.deepEqual(focusOf(state, panels), { panel: "results" })
})

test("the help takes the keys, and the panel behind it is still known", () => {
  const state = createState("dark")
  state.help = { offset: 0 }
  assert.deepEqual(focusOf(state, panels), { component: "help", modal: true })
  assert.deepEqual(panelFocus(state, panels), { panel: "profiles" })
})
