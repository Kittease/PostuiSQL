// The changes of the shell's own state. They take the state and do nothing else, so that keys,
// commands and tests share them.
import { type Settings, type ThemeName, withThemeName } from "../core/index.ts"
import { wholeTableSql } from "../db/linked-rows.ts"
import { openBuffer } from "./buffers/buffers.ts"
import { dialectOf } from "./engine.ts"
import {
  type AppState,
  mainPanels,
  type Notification,
  type OpenObject,
  type PanelId,
  sidebarPanels,
  type TabId,
} from "./state.ts"
import { themeOf } from "./theme-settings.ts"

// Copies, because the native build refuses to pass the tuples themselves as lists of any panel.
const sidebarColumn = sidebarPanels.map((id): PanelId => id)
const mainColumn = mainPanels.map((id): PanelId => id)

/** The panels that are not on the screen: a report takes the place of the SQL panel too. */
export function hiddenPanels({ report }: AppState): readonly PanelId[] {
  return report.opened === null ? [] : ["sql"]
}

/** The panels of a column that are on the screen. */
function shownIn(state: AppState, column: readonly PanelId[]): readonly PanelId[] {
  const hidden = hiddenPanels(state)
  return column.filter((id) => !hidden.includes(id))
}

/**
 * Gives the focus to a panel. While zoomed, that panel takes the work area. The SQL editor goes
 * back to normal mode when it loses the focus. While a report is open, it has the focus in place of
 * the SQL panel. A hidden sidebar comes back when one of its panels gets the focus, and stays.
 */
export function focusPanel(state: AppState, panel: PanelId): void {
  const id = hiddenPanels(state).includes(panel) ? "results" : panel
  if (state.focus === "sql" && id !== "sql") {
    state.editor.vim.settle()
    state.mode = "normal"
  }
  state.focus = id
  const sidebar = sidebarPanels.find((one) => one === id)
  if (sidebar !== undefined) {
    state.lastSidebar = sidebar
    state.panelSizes.sidebarHidden = false
  }
  const main = mainPanels.find((one) => one === id)
  if (main !== undefined) {
    state.lastMain = main
  }
}

/** Moves the focus along the numbers of the panels, around both ends. Skips a hidden sidebar. */
export function cyclePanel(state: AppState, step: number): void {
  const sidebar = state.panelSizes.sidebarHidden ? [] : sidebarColumn
  const order = [...sidebar, ...shownIn(state, mainColumn)]
  const next = wrapIndex(order.indexOf(state.focus) + step, order.length)
  focusPanel(state, order[next] ?? state.focus)
}

/** Keeps an index inside a list by going around its ends. */
export function wrapIndex(index: number, length: number): number {
  return ((index % length) + length) % length
}

/** A direction on the screen, as the vim key that means it. */
export type Direction = "h" | "j" | "k" | "l"

/** Moves the focus that many places further in a line of panels, and nowhere past its ends. */
function moveAlong(state: AppState, line: readonly PanelId[], step: number): void {
  const wanted = Math.max(0, Math.min(line.indexOf(state.focus) + step, line.length - 1))
  focusPanel(state, line[wanted] ?? state.focus)
}

/**
 * Moves the focus to the panel on that side, and nowhere past the last one. Between the sidebar
 * and the main pane, it goes back to the panel that had the focus there last. There is nothing on
 * the left of the main pane while the sidebar is hidden.
 *
 * @param sideBySide whether SQL and Results are next to each other on the screen. They are then two
 * steps to the right of the sidebar.
 */
export function movePanel(
  state: AppState,
  direction: Direction,
  count = 1,
  sideBySide = false,
): void {
  const inSidebar = sidebarColumn.includes(state.focus)
  const shown = shownIn(state, mainColumn)
  const main = state.panelSizes.resultsFirst ? shown.toReversed() : shown
  if (sideBySide && (direction === "h" || direction === "l")) {
    const sidebar: readonly PanelId[] = state.panelSizes.sidebarHidden ? [] : [state.lastSidebar]
    moveAlong(state, [...sidebar, ...main], direction === "l" ? count : -count)
    return
  }
  if (direction === "h" || direction === "l") {
    const isThere = inSidebar || !state.panelSizes.sidebarHidden
    if (isThere && inSidebar === (direction === "l")) {
      focusPanel(state, inSidebar ? state.lastMain : state.lastSidebar)
    }
    return
  }
  if (inSidebar || !sideBySide) {
    moveAlong(state, inSidebar ? sidebarColumn : main, direction === "j" ? count : -count)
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

/** The statement that shows the rows of what is open. */
function statementOf(state: AppState, open: OpenObject): string {
  return open.kind === "table" ? `${wholeTableSql(open.relation, dialectOf(state))};` : ""
}

/**
 * Shows something in the SQL and Results panels, in a buffer of its own. A table or a snippet that
 * is already open is shown as it was left: `sql` is then ignored. A new buffer holds `sql`: for a
 * table, the statement that reads all of it unless given. A report that hides these panels is
 * closed.
 *
 * Returns whether the buffer is new, which means that nothing ran in it yet.
 */
export function openObject(
  state: AppState,
  open: OpenObject,
  sql = statementOf(state, open),
): boolean {
  return openBuffer(state, open, sql)
}

/** Puts other settings in force until the app closes: no file changes. */
export function changeSettings(state: AppState, settings: Settings): void {
  state.settings = settings
  state.theme = themeOf(settings).theme
}

/**
 * Draws everything in the colours of a built-in theme from the next frame on. The colours that the
 * settings give to single tokens stay, as if the theme had been chosen in `config.toml`.
 */
export function setTheme(state: AppState, name: ThemeName): void {
  changeSettings(state, withThemeName(state.settings, name))
}

/**
 * Shows a message in the status line, after those already waiting. An error goes before the other
 * messages, and stays until the user dismisses it; the others stay a few seconds. A message that
 * would come just after the same one is not repeated. `:messages` shows it again later.
 */
export function notify(
  state: AppState,
  message: string,
  level: Notification["level"] = "info",
): void {
  const errors = state.notifications.filter((other) => other.level === "error")
  const others = state.notifications.filter((other) => other.level !== "error")
  const last = (level === "error" ? errors : others).at(-1)
  if (last !== undefined && last.message === message && last.level === level) {
    return
  }
  state.messages.log.add(message, level)
  state.notified++
  const added: Notification = { id: state.notified, message, level }
  state.notifications =
    level === "error" ? [...errors, added, ...others] : [...errors, ...others, added]
}

/** Removes the message shown: the next one takes its place. */
export function dismissNotification(state: AppState): void {
  state.notifications = state.notifications.slice(1)
}
