// The layout that the state holds: what the user chose, which panels it shows, and which ones the
// screen has room for. It imports no action, so that those that move the focus can use it.
import type { Rect } from "tui"
import { isSameLayout, type PanelLayout, withHidden } from "../../core/index.ts"
import { panelsWithoutRoom } from "../fit-layout.ts"
import { arrangeMain, builtInLayout, workOf } from "../layout.ts"
import { numberOf, shownIn } from "../place-layout.ts"
import { type AppState, type PanelId, sidebarPanels } from "../state.ts"

/** The panels that a report hides, besides those of the layout: it takes the place of SQL too. */
export function hiddenPanels({ report }: AppState): readonly PanelId[] {
  return report.opened === null ? [] : ["sql"]
}

/** The layout of someone who changed nothing. */
function firstLayout({ settings }: AppState): PanelLayout {
  return arrangeMain(builtInLayout, settings.layout.main)
}

/** The layout that the user chose, whether or not the screen has room for it. */
export function chosenLayout(state: AppState): PanelLayout {
  const { layout, settingWins } = state.panelSizes
  if (layout === null) {
    return firstLayout(state)
  }
  return settingWins ? arrangeMain(layout, state.settings.layout.main) : layout
}

/** Keeps another layout. One that is back to the first one counts as no change. */
export function changeLayout(state: AppState, layout: PanelLayout): void {
  const { panelSizes } = state
  panelSizes.layout = isSameLayout(layout, firstLayout(state)) ? null : layout
  panelSizes.settingWins = false
  const shown = shownIn(layout, []).map(numberOf)
  panelSizes.hiddenLists = panelSizes.hiddenLists.filter((list) => !shown.includes(list))
}

/** The panels that a screen has no room for, when none is zoomed: they leave it, and come back. */
export function panelsOut(state: AppState, screen: Rect): PanelId[] {
  const { recentPanels } = state
  return panelsWithoutRoom(chosenLayout(state), workOf(screen), hiddenPanels(state), recentPanels)
}

/**
 * Brings panels back when the screen has no room for one of them, in place of others: they count as
 * those that had the focus just before the one that has it.
 */
export function bringPanels(state: AppState, screen: Rect, ids: readonly PanelId[]): void {
  if (!panelsOut(state, screen).some((id) => ids.includes(id))) {
    return
  }
  const others = state.recentPanels.filter((id) => id !== state.focus)
  state.recentPanels = [
    state.focus,
    ...others.filter((id) => ids.includes(id)),
    ...others.filter((id) => !ids.includes(id)),
  ]
}

/** Whether the layout shows a panel, on the screen or not: the zoom and the want of room are apart. */
export function isShown(state: AppState, id: PanelId): boolean {
  return shownIn(chosenLayout(state), hiddenPanels(state)).includes(id)
}

/** The numbers of the lists that are shown, wherever they are. */
function shownLists(state: AppState): number[] {
  return shownIn(chosenLayout(state), [])
    .filter((id) => sidebarPanels.some((list) => list === id))
    .map(numberOf)
}

/** Whether none of the lists is shown. */
export function isSidebarHidden(state: AppState): boolean {
  return shownLists(state).length === 0
}

/** Hides the lists that are shown, and remembers them to show them again. */
export function hideLists(state: AppState): void {
  const { panelSizes } = state
  const lists = shownLists(state)
  // One that was shown again by itself is still of the same group.
  panelSizes.hiddenLists = [...panelSizes.hiddenLists, ...lists].sort((one, other) => one - other)
  changeLayout(state, withHidden(chosenLayout(state), lists, true))
}

/** Shows the lists that were hidden together, or all of them when none was. */
export function showLists(state: AppState): void {
  const { hiddenLists } = state.panelSizes
  const lists = hiddenLists.length > 0 ? hiddenLists : sidebarPanels.map(numberOf)
  changeLayout(state, withHidden(chosenLayout(state), lists, false))
}

/** Shows a panel where the layout has it, and with its size. Does nothing when it is shown. */
export function showPanel(state: AppState, id: PanelId): void {
  const layout = chosenLayout(state)
  if (!shownIn(layout, []).includes(id)) {
    changeLayout(state, withHidden(layout, [numberOf(id)], false))
  }
}

/** Hides a panel where it is. Gives false, and changes nothing, when no other one is shown. */
export function hidePanel(state: AppState, id: PanelId): boolean {
  const layout = withHidden(chosenLayout(state), [numberOf(id)], true)
  if (shownIn(layout, hiddenPanels(state)).length === 0) {
    return false
  }
  changeLayout(state, layout)
  return true
}
