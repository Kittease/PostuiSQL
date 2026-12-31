// How SQL and Results share the main pane, read from the state. It imports no action, so that those
// that move the focus can use it.
import type { PanelLayout } from "../../core/index.ts"
import { hasRoomSideBySide, layoutFor, type MainPane } from "../layout.ts"
import type { AppState } from "../state.ts"

/** How SQL and Results are to be placed: as the user placed them, or else as the settings say. */
export function mainPaneOf({ panelSizes, settings }: AppState): MainPane {
  const { arrangement, resultsFirst, sqlColumns, settingWins } = panelSizes
  return {
    arrangement: settingWins ? settings.layout.main : (arrangement ?? settings.layout.main),
    resultsFirst,
    sqlColumns,
  }
}

/** The layout of the panels on a screen of that many columns, as if none was zoomed. */
export function layoutOfState(state: AppState, columns: number): PanelLayout {
  const { sizes, sidebarHidden } = state.panelSizes
  return layoutFor(
    {
      focus: state.focus,
      expanded: state.lastSidebar,
      zoomed: false,
      sidebarHidden,
      sizes,
      main: mainPaneOf(state),
      contentRows: () => 0,
    },
    columns,
  )
}

/** Whether SQL and Results are both there, and to be side by side. The screen can lack the room. */
function isAskedSideBySide(state: AppState): boolean {
  return state.report.opened === null && mainPaneOf(state).arrangement === "side-by-side"
}

/** Whether SQL and Results are side by side on a screen of that many columns. */
export function isSideBySide(state: AppState, columns: number): boolean {
  return isAskedSideBySide(state) && hasRoomSideBySide(columns, state.panelSizes.sidebarHidden)
}

/** Whether they are stacked only because a screen of that many columns has no room for more. */
export function lacksRoom(state: AppState, columns: number): boolean {
  return isAskedSideBySide(state) && !hasRoomSideBySide(columns, state.panelSizes.sidebarHidden)
}
