import type { Focus } from "./keymap/keymap.ts"
import type { Panel } from "./panel.ts"
import type { AppState } from "./state.ts"

/** What has the focus among the panels, even while something is drawn over them. */
export function panelFocus(state: AppState, panels: readonly Panel[]): Focus {
  const panel = panels.find((candidate) => candidate.id === state.focus)
  const list = panel?.list?.(state) ?? null
  const component = panel?.component?.(state) ?? (list === null ? null : "list")
  return component === null ? { panel: state.focus } : { panel: state.focus, component }
}

/** What the next key is for. */
export function focusOf(state: AppState, panels: readonly Panel[]): Focus {
  if (state.help !== null) {
    return { component: "help", modal: true }
  }
  return state.searching === null ? panelFocus(state, panels) : { component: "search", modal: true }
}
