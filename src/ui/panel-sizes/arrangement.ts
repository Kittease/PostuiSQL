// The layout that the state holds: what the user chose, what the screen has room for, and which
// panels are shown. It imports no action, so that those that move the focus can use it.
import type { Rect } from "tui"
import { isSameLayout, type PanelLayout, withHidden } from "../../core/index.ts"
import { arrangeMain, builtInLayout, hasRoomFor, layoutIn, workOf } from "../layout.ts"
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
}

/** Whether a screen has room for the layout that the user chose. */
export function hasRoom(state: AppState, screen: Rect): boolean {
  return hasRoomFor(chosenLayout(state), workOf(screen), hiddenPanels(state))
}

/** The layout of the panels on a screen, as if none was zoomed. */
export function layoutOfState(state: AppState, screen: Rect): PanelLayout {
  return layoutIn(workOf(screen), chosenLayout(state), hiddenPanels(state))
}

/** Whether a panel is on the screen when none is zoomed. */
export function isShown(state: AppState, id: PanelId): boolean {
  return shownIn(chosenLayout(state), hiddenPanels(state)).includes(id)
}

/** Whether none of the lists is shown. */
export function isSidebarHidden(state: AppState): boolean {
  return !shownIn(chosenLayout(state), []).some((id) => sidebarPanels.some((list) => list === id))
}

/** Hides the lists, or shows them all again. */
export function setSidebarHidden(state: AppState, hidden: boolean): void {
  changeLayout(state, withHidden(chosenLayout(state), sidebarPanels.map(numberOf), hidden))
}

/** Shows a panel that the layout hides. A list comes back with the others when they all are hidden. */
export function showPanel(state: AppState, id: PanelId): void {
  const layout = chosenLayout(state)
  if (shownIn(layout, []).includes(id)) {
    return
  }
  if (isSidebarHidden(state) && sidebarPanels.some((list) => list === id)) {
    setSidebarHidden(state, false)
  } else {
    changeLayout(state, withHidden(layout, [numberOf(id)], false))
  }
}
