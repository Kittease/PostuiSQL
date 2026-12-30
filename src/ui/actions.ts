// The changes of the shell's own state. They take the state and do nothing else, so that keys,
// commands and tests share them.
import type { ThemeName } from "../core/index.ts"
import {
  type AppState,
  type Notification,
  type OpenObject,
  type PanelId,
  sidebarPanels,
  type TabId,
} from "./state.ts"
import { themes } from "./theme.ts"

/** Gives the focus to a panel. While zoomed, that panel takes the work area. */
export function focusPanel(state: AppState, id: PanelId): void {
  state.focus = id
  const sidebar = sidebarPanels.find((panel) => panel === id)
  if (sidebar !== undefined) {
    state.lastSidebar = sidebar
  }
}

/** Makes the focused panel fill the work area, or puts every panel back. */
export function toggleZoom(state: AppState): void {
  state.zoomed = !state.zoomed
}

/** Chooses a tab of the results panel. */
export function showTab(state: AppState, id: TabId): void {
  state.tab = id
}

/** Changes what the SQL and Results panels are about, starting with its rows. */
export function openObject(state: AppState, open: OpenObject): void {
  state.open = open
  state.tab = "results"
}

/** Draws everything in the colours of a built-in theme from the next frame on. */
export function setTheme(state: AppState, name: ThemeName): void {
  state.theme = themes[name]
}

/** Shows a message in the status line, in place of the previous one. */
export function notify(
  state: AppState,
  message: string,
  level: Notification["level"] = "info",
): void {
  state.notification = { message, level }
}
