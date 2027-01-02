// The changes of the shell's own state. They take the state and do nothing else, so that keys,
// commands and tests share them.
import { type PanelLayout, type Settings, type ThemeName, withThemeName } from "../core/index.ts"
import { rowNumberIn, wholeTableSql } from "../db/linked-rows.ts"
import { openBuffer } from "./buffers/buffers.ts"
import { dialectOf } from "./engine.ts"
import { hiddenPanels, showPanel } from "./panel-sizes/arrangement.ts"
import {
  type AppState,
  type Notification,
  type OpenObject,
  type PanelId,
  sidebarPanels,
  type TabId,
} from "./state.ts"
import { themeOf } from "./theme-settings.ts"
import { panelBeside, panelsByNumber } from "./walk-layout.ts"

/**
 * Gives the focus to a panel. While zoomed, that panel takes the work area. The SQL editor goes
 * back to normal mode when it loses the focus. While a report is open, it has the focus in place of
 * the SQL panel. A panel that the layout hides comes back, and stays.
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
  showPanel(state, id)
  state.recentPanels = [id, ...state.recentPanels.filter((one) => one !== id)]
}

/** Moves the focus along the numbers of the panels, around both ends. Skips those that are hidden. */
export function cyclePanel(state: AppState, layout: PanelLayout, step: number): void {
  const order = panelsByNumber(layout, hiddenPanels(state))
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
 * Moves the focus that many panels further on that side of a layout, and nowhere past the last one.
 * Where several panels are on that side, it goes back to the one that had the focus last.
 */
export function movePanel(
  state: AppState,
  layout: PanelLayout,
  direction: Direction,
  count = 1,
): void {
  const input = { hidden: hiddenPanels(state), recent: state.recentPanels }
  let id = state.focus
  for (let step = 0; step < count; step++) {
    const next = panelBeside(layout, id, direction, input)
    if (next === null) {
      break
    }
    id = next
  }
  focusPanel(state, id)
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
  if (open.kind !== "table") {
    return ""
  }
  const { relation } = open
  return `${wholeTableSql(relation, dialectOf(state), rowNumberIn(state.schema.snapshot, relation))};`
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
  if (addNotification(state, message, level, false)) {
    state.messages.log.add(message, level)
  }
}

/**
 * Puts a message in the status line as `notify` does, without keeping it for `:messages`.
 *
 * @param isNamed whether its text starts with the name of the connection it comes from.
 * @returns whether it was added, and not the same as the one before.
 */
export function addNotification(
  state: AppState,
  message: string,
  level: Notification["level"],
  isNamed: boolean,
): boolean {
  const errors = state.notifications.filter((other) => other.level === "error")
  const others = state.notifications.filter((other) => other.level !== "error")
  const last = (level === "error" ? errors : others).at(-1)
  if (last !== undefined && last.message === message && last.level === level) {
    return false
  }
  state.notified++
  const added: Notification = { id: state.notified, message, level, isNamed }
  state.notifications =
    level === "error" ? [...errors, added, ...others] : [...errors, ...others, added]
  return true
}

/** Removes the message shown: the next one takes its place. */
export function dismissNotification(state: AppState): void {
  state.notifications = state.notifications.slice(1)
}
