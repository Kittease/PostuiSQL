import { focusedField, isTyped, openedDialog } from "./components/dialog.ts"
import { formSuggestionsComponent } from "./components/form-suggestions.ts"
import type { Focus, Mode } from "./keymap/keymap.ts"
import type { Feature, Panel } from "./panel.ts"
import type { AppState } from "./state.ts"

/** The component that has the keys while the help is searched, and while it shows what was found. */
export const helpSearchComponent = "help-search"

/** What has the focus among the panels, even while something is drawn over them. */
export function panelFocus(state: AppState, panels: readonly Panel[]): Focus {
  const panel = panels.find((candidate) => candidate.id === state.focus)
  const list = panel?.list?.(state) ?? null
  const component = panel?.component?.(state) ?? null
  if (list !== null) {
    return component === null
      ? { panel: state.focus, component: "list" }
      : { panel: state.focus, component: "list", around: component }
  }
  return component === null ? { panel: state.focus } : { panel: state.focus, component }
}

/** Whether the next key is for the command line. A dialog opened meanwhile goes first. */
export function isTypingCommand(state: AppState): boolean {
  return state.commandLine.typed !== null && openedDialog(state) === null
}

/** Whether the search of the help is being typed. */
export function isSearchingHelp({ help, searching }: AppState): boolean {
  return help !== null && searching !== null && searching.component === helpSearchComponent
}

/** What has the keys in the help: what is typed, or the list, whose Escape first ends a search. */
function helpFocus(state: AppState): Focus {
  if (isSearchingHelp(state)) {
    return { component: helpSearchComponent, around: "search", modal: true }
  }
  return (state.help?.query ?? "") === ""
    ? { component: "help", modal: true }
    : { component: helpSearchComponent, around: "help", modal: true }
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
    return helpFocus(state)
  }
  // A search that was typed in a panel ends when a dialog opens: this one is of the dialog.
  if (state.searching !== null) {
    const { component } = state.searching
    return component === undefined
      ? { component: "search", modal: true }
      : { component, around: "search", modal: true }
  }
  if (isTypingCommand(state)) {
    return { component: "command-line", modal: true }
  }
  if (dialog === null) {
    const focus = features.map((feature) => feature.focus?.(state) ?? null)
    return focus.findLast((one) => one !== null) ?? panelFocus(state, panels)
  }
  if (dialog.kind === "select") {
    return { component: "list", around: "select", modal: true }
  }
  if (dialog.kind === "form" && (focusedField(dialog)?.suggestions ?? null) !== null) {
    const focus: Focus = { component: formSuggestionsComponent, around: "form", modal: true }
    return dialog.component === "" ? focus : { ...focus, outside: dialog.component }
  }
  return dialog.kind === "form" && dialog.component !== ""
    ? { component: "form", around: dialog.component, modal: true }
    : { component: dialog.kind, modal: true }
}

/**
 * The feature that gets the next key in place of the panel, or null when none does or when something
 * else is in front of it. As in `focusOf`, the last one drawn wins.
 */
export function featureInFront(state: AppState, features: readonly Feature[]): Feature | null {
  return openedDialog(state) !== null ||
    state.help !== null ||
    state.searching !== null ||
    isTypingCommand(state)
    ? null
    : (features.findLast((feature) => (feature.focus?.(state) ?? null) !== null) ?? null)
}

/**
 * The mode the next key is read in, for the same thing as `focusOf`. A search, the command line and a
 * dialog have their own, and so do some components of the panels. `state.mode` is the one of the other
 * panels, which waits behind them: what takes all the keys must not read them in it, or none of its
 * keys works when the editor behind is selecting.
 */
export function modeOf(
  state: AppState,
  panels: readonly Panel[],
  features: readonly Feature[] = [],
): Mode {
  const dialog = openedDialog(state)
  if (dialog === null && state.help !== null) {
    return isSearchingHelp(state) ? "command" : "normal"
  }
  if (state.searching !== null || isTypingCommand(state)) {
    return "command"
  }
  if (dialog === null) {
    const feature = featureInFront(state, features)
    if (feature !== null) {
      const isModal = feature.focus?.(state)?.modal === true
      return feature.mode?.(state) ?? (isModal ? "normal" : state.mode)
    }
    const panel = panels.find((candidate) => candidate.id === state.focus)
    return panel?.mode?.(state) ?? state.mode
  }
  const field = focusedField(dialog)
  return field !== null && isTyped(field) ? "insert" : "normal"
}
