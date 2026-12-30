import type { Focus } from "./keymap/keymap.ts"
import type { Panel } from "./panel.ts"
import type { AppState } from "./state.ts"

/** What the next key is for: the focused panel, and its component when it has one. */
export function focusOf(state: AppState, panels: readonly Panel[]): Focus {
  const panel = panels.find((candidate) => candidate.id === state.focus)
  const component = panel?.component?.(state) ?? null
  return component === null ? { panel: state.focus } : { panel: state.focus, component }
}
