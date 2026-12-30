import assert from "node:assert/strict"
import { test } from "node:test"
import { focusOf } from "./focus.ts"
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
