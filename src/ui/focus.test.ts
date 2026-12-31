import assert from "node:assert/strict"
import { test } from "node:test"
import { createList } from "./components/list.ts"
import { focusOf, helpSearchComponent, modeOf, panelFocus } from "./focus.ts"
import type { Feature, Panel } from "./panel.ts"
import { createState, type TypedSearch } from "./state.ts"

const draw = () => {}

/** A search being typed. */
const typed: TypedSearch = {
  pattern: () => "",
  type: () => {},
  accept: () => null,
  cancel: () => {},
}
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
  const state = createState()
  assert.deepEqual(focusOf(state, panels), { panel: "profiles" })
  state.focus = "results"
  assert.deepEqual(focusOf(state, panels), { panel: "results", component: "grid" })
  state.tab = "chart"
  assert.deepEqual(focusOf(state, panels), { panel: "results" })
})

test("a panel with a list has the keys of lists, then those of its component", () => {
  const state = createState()
  const list = createList()
  const withList: Panel = { id: "profiles", name: "Profiles", list: () => list, draw }
  assert.deepEqual(focusOf(state, [withList]), { panel: "profiles", component: "list" })
  const withBoth: Panel = { ...withList, component: () => "form" }
  assert.deepEqual(focusOf(state, [withBoth]), {
    panel: "profiles",
    component: "list",
    around: "form",
  })
  const withoutList: Panel = { ...withList, list: () => null }
  assert.deepEqual(focusOf(state, [withoutList]), { panel: "profiles" })
})

test("a search being typed takes the keys, whatever the panel", () => {
  const state = createState()
  state.searching = typed
  state.focus = "results"
  assert.deepEqual(focusOf(state, panels), { component: "search", modal: true })
})

test("the help takes the keys, and the panel behind it is still known", () => {
  const state = createState()
  state.help = { offset: 0, ignored: "", query: "", left: 0 }
  assert.deepEqual(focusOf(state, panels), { component: "help", modal: true })
  assert.deepEqual(panelFocus(state, panels), { panel: "profiles" })
})

test("a search in the help takes the keys, and what was found has a key of its own", () => {
  const state = createState()
  state.help = { offset: 0, ignored: "", query: "", left: 0 }
  state.searching = { ...typed, component: helpSearchComponent }
  const typing = { component: "help-search", around: "search", modal: true }
  assert.deepEqual(focusOf(state, panels), typing)
  assert.equal(modeOf(state, panels), "command")
  state.help.query = "row"
  assert.deepEqual(focusOf(state, panels), typing)
  state.searching = null
  const found = { component: "help-search", around: "help", modal: true }
  assert.deepEqual(focusOf(state, panels), found)
  assert.equal(modeOf(state, panels), "normal")
})

test("the last feature that wants the keys gets them, below a search and the help", () => {
  const state = createState()
  const wants = (component: string | null): Feature => ({
    focus: () => (component === null ? null : { component, modal: true }),
  })
  const features = [wants("dialog"), wants("menu"), wants(null), {}]
  assert.deepEqual(focusOf(state, panels, features), { component: "menu", modal: true })
  assert.deepEqual(focusOf(state, panels, [wants(null), {}]), { panel: "profiles" })
  state.searching = typed
  assert.deepEqual(focusOf(state, panels, features), { component: "search", modal: true })
  state.help = { offset: 0, ignored: "", query: "", left: 0 }
  assert.deepEqual(focusOf(state, panels, features), { component: "help", modal: true })
})
