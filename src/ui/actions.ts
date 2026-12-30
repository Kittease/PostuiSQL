// The changes of the shell's own state. They take the state and do nothing else, so that keys,
// commands and tests share them.
import { quoteIdentifier, type Settings, type ThemeName, withThemeName } from "../core/index.ts"
import { createEditor } from "./editor/editor.ts"
import { closeReport } from "./report/report.state.ts"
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
 * the SQL panel.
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
  }
  const main = mainPanels.find((one) => one === id)
  if (main !== undefined) {
    state.lastMain = main
  }
}

/** Moves the focus along the numbers of the panels, around both ends. */
export function cyclePanel(state: AppState, step: number): void {
  const order = [...sidebarColumn, ...shownIn(state, mainColumn)]
  const next = wrapIndex(order.indexOf(state.focus) + step, order.length)
  focusPanel(state, order[next] ?? state.focus)
}

/** Keeps an index inside a list by going around its ends. */
export function wrapIndex(index: number, length: number): number {
  return ((index % length) + length) % length
}

/** A direction on the screen, as the vim key that means it. */
export type Direction = "h" | "j" | "k" | "l"

/**
 * Moves the focus to the panel on that side, and nowhere past the last one. Between the sidebar
 * and the main pane, it goes back to the panel that had the focus there last.
 */
export function movePanel(state: AppState, direction: Direction, count = 1): void {
  const inSidebar = sidebarColumn.includes(state.focus)
  if (direction === "h" || direction === "l") {
    if (inSidebar === (direction === "l")) {
      focusPanel(state, inSidebar ? state.lastMain : state.lastSidebar)
    }
    return
  }
  const column = inSidebar ? sidebarColumn : shownIn(state, mainColumn)
  const wanted = column.indexOf(state.focus) + (direction === "j" ? count : -count)
  focusPanel(state, column[Math.max(0, Math.min(wanted, column.length - 1))] ?? state.focus)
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
function statementOf(open: OpenObject): string {
  if (open.kind === "query") {
    return ""
  }
  const { schema, name } = open.relation
  return `SELECT * FROM ${quoteIdentifier(schema)}.${quoteIdentifier(name)};`
}

/**
 * Changes what the SQL and Results panels are about, starting with its rows. The SQL panel gets
 * `sql`: for a table, the statement that reads all of it unless given. A report that hides these
 * panels is closed.
 */
export function openObject(state: AppState, open: OpenObject, sql = statementOf(open)): void {
  if (state.focus === "sql") {
    state.mode = "normal"
  }
  closeReport(state)
  state.open = open
  state.editor = createEditor(sql, state.editor.options)
  state.tab = "results"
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
 * would come just after the same one is not repeated.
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
  state.notified++
  const added: Notification = { id: state.notified, message, level }
  state.notifications =
    level === "error" ? [...errors, added, ...others] : [...errors, ...others, added]
}

/** Removes the message shown: the next one takes its place. */
export function dismissNotification(state: AppState): void {
  state.notifications = state.notifications.slice(1)
}
