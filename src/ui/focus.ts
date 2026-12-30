import { focusedField, isTyped, openedDialog } from "./components/dialog.ts"
import type { Focus, Mode } from "./keymap/keymap.ts"
import type { Feature, Panel } from "./panel.ts"
import type { AppState } from "./state.ts"

/** What has the focus among the panels, even while something is drawn over them. */
export function panelFocus(state: AppState, panels: readonly Panel[]): Focus {
  const panel = panels.find((candidate) => candidate.id === state.focus)
  const list = panel?.list?.(state) ?? null
  const component = panel?.component?.(state) ?? (list === null ? null : "list")
  return component === null ? { panel: state.focus } : { panel: state.focus, component }
}

/** Whether the next key is for the command line. A dialog opened meanwhile goes first. */
export function isTypingCommand(state: AppState): boolean {
  return state.commandLine.typed !== null && openedDialog(state) === null
}

/**
 * What the next key is for: the dialog, then the help, then the search of a list, then the command
 * line, then a feature drawn over the panels, then the panel.
 *
 * @param features in the order they are drawn: the last one that wants the keys gets them.
 */
export function focusOf(
  state: AppState,
  panels: readonly Panel[],
  features: readonly Feature[] = [],
): Focus {
  const dialog = openedDialog(state)
  if (dialog === null && state.help !== null) {
    return { component: "help", modal: true }
  }
  // A search that was typed in a panel ends when a dialog opens: this one is of the dialog.
  if (state.searching !== null) {
    return { component: "search", modal: true }
  }
  if (isTypingCommand(state)) {
    return { component: "command-line", modal: true }
  }
  if (dialog === null) {
    const focus = features.map((feature) => feature.focus?.(state) ?? null)
    return focus.findLast((one) => one !== null) ?? panelFocus(state, panels)
  }
  return dialog.kind === "select"
    ? { component: "list", around: "select", modal: true }
    : { component: dialog.kind, modal: true }
}

/**
 * The mode the next key is read in. A search, the command line and a dialog have their own: `state.mode` is the one
 * of the panels, which waits behind them.
 */
export function modeOf(state: AppState): Mode {
  if (state.searching !== null || isTypingCommand(state)) {
    return "command"
  }
  const dialog = openedDialog(state)
  if (dialog === null) {
    return state.mode
  }
  const field = focusedField(dialog)
  return field !== null && isTyped(field) ? "insert" : "normal"
}
