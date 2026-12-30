// The keys of the shell: moving between panels and tabs, zooming, and leaving.
import {
  cyclePanel,
  type Direction,
  focusPanel,
  movePanel,
  showTab,
  toggleZoom,
  wrapIndex,
} from "./actions.ts"
import type { Action, Hint } from "./keymap/keymap.ts"
import type { App } from "./panel.ts"
import { panels } from "./panels/index.ts"
import type { AppState } from "./state.ts"
import { activeTab, availableTabs } from "./tabs/index.ts"

export const order = 10

/**
 * Shows the tab that many places further among those that exist, around both ends. Does nothing
 * while a report hides them.
 */
export function cycleTab(state: AppState, step: number): void {
  if (state.report.opened !== null) {
    return
  }
  const tabs = availableTabs(state)
  const active = activeTab(state).id
  const at = tabs.findIndex((tab) => tab.id === active)
  const next = tabs[wrapIndex(at + step, tabs.length)]
  if (next !== undefined) {
    showTab(state, next.id)
  }
}

function moveAction(state: AppState, direction: Direction, name: string, where: string): Action {
  return {
    id: `panel.${name}`,
    description: `go to the panel ${where}`,
    bindings: [
      { context: "global", keys: `ctrl+${direction}` },
      { context: "global", keys: `ctrl+w ${direction}` },
    ],
    run: ({ count }) => movePanel(state, direction, count),
  }
}

/** The actions of the shell. */
export function shellActions(app: App): readonly Action[] {
  const { state } = app
  const tabHint: Hint = {
    label: "tabs",
    panel: "results",
    when: () => state.report.opened === null,
  }
  const jumps = panels.map(
    (panel, index): Action => ({
      id: `panel.${panel.id}`,
      description: `go to ${panel.name}`,
      bindings: [{ context: "global", keys: `g${index + 1}` }],
      run: () => focusPanel(state, panel.id),
    }),
  )
  return [
    {
      id: "tab.previous",
      description: "show the previous tab of the results",
      hint: tabHint,
      bindings: [{ context: "global", keys: "[" }],
      run: ({ count }) => cycleTab(state, -count),
    },
    {
      id: "tab.next",
      description: "show the next tab of the results",
      hint: tabHint,
      bindings: [{ context: "global", keys: "]" }],
      run: ({ count }) => cycleTab(state, count),
    },
    {
      id: "panel.next",
      description: "go to the next panel",
      hint: { label: "next panel" },
      bindings: [
        { context: "global", keys: "tab" },
        { context: "global", keys: "ctrl+w w" },
      ],
      run: ({ count }) => cyclePanel(state, count),
    },
    {
      id: "panel.previous",
      description: "go to the previous panel",
      bindings: [
        { context: "global", keys: "shift+tab" },
        { context: "global", keys: "ctrl+w W" },
      ],
      run: ({ count }) => cyclePanel(state, -count),
    },
    moveAction(state, "h", "left", "on the left"),
    moveAction(state, "j", "down", "below"),
    moveAction(state, "k", "up", "above"),
    moveAction(state, "l", "right", "on the right"),
    ...jumps,
    {
      id: "panel.zoom",
      description: "zoom the panel, or put the others back",
      hint: { label: "zoom" },
      bindings: [{ context: "global", keys: "+" }],
      run: () => toggleZoom(state),
    },
    {
      id: "app.quit",
      description: "quit",
      hint: { label: "quit" },
      bindings: [{ context: "global", keys: "q" }],
      run: () => app.quit(),
    },
  ]
}
