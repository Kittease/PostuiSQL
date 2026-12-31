// The layout that the state holds: what the user chose, which panels it shows, and which ones the
// screen has room for. It imports no action, so that those that move the focus can use it.
import type { Rect } from "tui"
import {
  defaultLayoutName,
  isSameLayout,
  type NamedLayout,
  type PanelLayout,
  withHidden,
} from "../../core/index.ts"
import { panelsWithoutRoom } from "../fit-layout.ts"
import { builtInLayout, workOf } from "../layout.ts"
import { numberOf, shownIn } from "../place-layout.ts"
import { type AppState, type PanelId, sidebarPanels } from "../state.ts"

/** The panels that a report hides, besides those of the layout: it takes the place of SQL too. */
export function hiddenPanels({ report }: AppState): readonly PanelId[] {
  return report.opened === null ? [] : ["sql"]
}

function layoutNamed({ settings }: AppState, name: string): NamedLayout | undefined {
  return settings.layout.find((one) => one.name === name)
}

const builtIn: NamedLayout = { name: defaultLayoutName, layout: builtInLayout }

/** The layout that PostuiSQL starts with. */
function firstLayout(state: AppState): NamedLayout {
  return layoutNamed(state, defaultLayoutName) ?? builtIn
}

/** Every layout with a name: `default`, then the others in the order of the files. */
export function namedLayouts(state: AppState): readonly NamedLayout[] {
  const others = state.settings.layout.filter(({ name }) => name !== defaultLayoutName)
  return [firstLayout(state), ...others]
}

/** The named layout that the user is on, without what they changed. */
export function currentLayout(state: AppState): NamedLayout {
  return layoutNamed(state, state.panelSizes.name) ?? firstLayout(state)
}

/** Goes to a layout by its name, and forgets what was changed. */
export function chooseLayout(state: AppState, name: string): void {
  const { panelSizes } = state
  panelSizes.name = name
  panelSizes.layout = null
  panelSizes.hiddenLists = []
}

/** The layout that the user chose, whether or not the screen has room for it. */
export function chosenLayout(state: AppState): PanelLayout {
  return state.panelSizes.layout ?? currentLayout(state).layout
}

/** Keeps another layout. One that is back to the one with the name counts as no change. */
export function changeLayout(state: AppState, layout: PanelLayout): void {
  const { panelSizes } = state
  panelSizes.layout = isSameLayout(layout, currentLayout(state).layout) ? null : layout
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

/** Whether a panel is the only one that is shown. */
export function isAlone(state: AppState, id: PanelId): boolean {
  return shownIn(chosenLayout(state), hiddenPanels(state)).every((one) => one === id)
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

/**
 * Whether the hint line says how to show a panel again: when the layout hides it, unless it is one of
 * the four lists while none is shown, since one key then brings them all. Going to SQL shows nothing
 * while a report hides it.
 */
export function needsShowHint(state: AppState, id: PanelId): boolean {
  return (
    !state.zoomed &&
    state.busy.length === 0 &&
    !hiddenPanels(state).includes(id) &&
    !shownIn(chosenLayout(state), []).includes(id) &&
    !(isSidebarHidden(state) && sidebarPanels.some((list) => list === id))
  )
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
