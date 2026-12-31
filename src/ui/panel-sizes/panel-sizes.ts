// The sizes that the user gave to the panels and whether the sidebar is hidden, kept in the state
// directory of the user. They have a file of their own: that of the last session belongs to a saved
// profile, and these do not.
import { join } from "node:path"
import type { Services } from "../../core/index.ts"
import { focusPanel, notify } from "../actions.ts"
import { displayKeys } from "../keymap/keys.ts"
import { automaticSizes, type PanelSizes, resizeSidebar, resizeSql } from "../layout.ts"
import type { App } from "../panel.ts"
import { contentRowsOf } from "../panels/index.ts"
import { sidebarPanels } from "../state.ts"

/** The id of the action that hides the sidebar and shows it again. */
export const toggleSidebarAction = "panel.toggle-sidebar"

/** The file that holds the sizes. */
export function panelSizesPath({ config }: Services): string {
  return join(config.directories.state, "panels.json")
}

function sizeOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null
}

/** The object in the file, or null when it holds anything else. */
function contentOfFile(text: string): Record<string, unknown> | null {
  let content: unknown
  try {
    content = JSON.parse(text)
  } catch {
    return null
  }
  return typeof content === "object" && content !== null
    ? (content as Record<string, unknown>)
    : null
}

/** Reads the sizes in the content of the file. What is not a size counts as none. */
export function parsePanelSizes(text: string): PanelSizes {
  const content = contentOfFile(text)
  return content === null
    ? automaticSizes
    : { sidebarColumns: sizeOf(content.sidebarColumns), sqlRows: sizeOf(content.sqlRows) }
}

/** Whether the content of the file hides the sidebar. Only `true` does. */
export function parseSidebarHidden(text: string): boolean {
  return contentOfFile(text)?.sidebarHidden === true
}

/** What the file holds. A sidebar that is there is not written, as before it could be hidden. */
function fileText({ sidebarColumns, sqlRows }: PanelSizes, sidebarHidden: boolean): string {
  const text = sidebarHidden
    ? JSON.stringify({ sidebarColumns, sqlRows, sidebarHidden })
    : JSON.stringify({ sidebarColumns, sqlRows })
  return `${text}\n`
}

function isSame(one: PanelSizes, other: PanelSizes): boolean {
  return one.sidebarColumns === other.sidebarColumns && one.sqlRows === other.sqlRows
}

/** Hides the sidebar. The panel of the main pane that had the focus last takes it from there. */
function hideSidebar(app: App): void {
  const { state } = app
  state.panelSizes.sidebarHidden = true
  if (isInSidebar(app)) {
    focusPanel(state, state.lastMain)
  }
}

/**
 * Gives the panels their sizes of the last time, unless the user resized one meanwhile, and hides
 * the sidebar if it was. A file that is missing, damaged or cannot be read counts as none.
 */
export async function loadPanelSizes(app: App): Promise<void> {
  const { state, services } = app
  const { panelSizes } = state
  let text: string | null = null
  try {
    text = await services.files.readText(panelSizesPath(services))
  } catch {
    return
  }
  if (text !== null) {
    panelSizes.saved = parsePanelSizes(text)
    if (isSame(panelSizes.sizes, automaticSizes)) {
      panelSizes.sizes = panelSizes.saved
    }
    panelSizes.savedHidden = parseSidebarHidden(text)
    if (panelSizes.savedHidden) {
      hideSidebar(app)
    }
  }
}

/** Writes the file when it changed. The interface is closed by then: a failure is not told. */
export async function savePanelSizes({ state, services }: App): Promise<void> {
  const { sizes, saved, sidebarHidden, savedHidden } = state.panelSizes
  if (isSame(sizes, saved) && sidebarHidden === savedHidden) {
    return
  }
  state.panelSizes.saved = sizes
  state.panelSizes.savedHidden = sidebarHidden
  try {
    const text = fileText(sizes, sidebarHidden)
    await services.files.writeText(panelSizesPath(services), text, { private: true })
  } catch {
    // The panels have their sizes of before the next time.
  }
}

/** Whether the focused panel is in the sidebar. */
function isInSidebar({ state }: App): boolean {
  return sidebarPanels.some((id) => id === state.focus)
}

/** Whether the panels can be resized now. Says why when they cannot. */
function canResize({ state }: App): boolean {
  if (state.zoomed) {
    notify(state, "A zoomed panel has all the room. Leave the zoom to resize it.")
  }
  return !state.zoomed
}

/** Hides the sidebar, or shows it again as wide as it was. Says why when it cannot. */
export function toggleSidebar(app: App): void {
  const { state } = app
  if (state.zoomed) {
    notify(state, "A zoomed panel has all the room. Leave the zoom to hide or show the sidebar.")
  } else if (state.panelSizes.sidebarHidden) {
    state.panelSizes.sidebarHidden = false
  } else {
    hideSidebar(app)
  }
}

/** Says that the width of the main pane cannot change, and how to get the sidebar back. */
function tellHidden({ state, keymap }: App): void {
  const toggle = keymap.bindings().find(({ action }) => action === toggleSidebarAction)
  const keys = toggle === undefined ? ":sidebar" : displayKeys(toggle.chords)
  notify(state, `The sidebar is hidden, so no width can change. ${keys} shows it again.`)
}

/** Makes the focused panel wider, or narrower when `by` is negative. */
export function widenPanel(app: App, by: number): void {
  if (!canResize(app)) {
    return
  }
  if (app.state.panelSizes.sidebarHidden) {
    tellHidden(app)
  } else {
    const { panelSizes } = app.state
    const change = isInSidebar(app) ? by : -by
    panelSizes.sizes = resizeSidebar(app.screen(), panelSizes.sizes, change)
  }
}

/**
 * Makes the focused panel larger, or smaller when `by` is negative: SQL and Results in height, and
 * a panel of the sidebar in width, since the heights there follow the focus and the content.
 */
export function growPanel(app: App, by: number): void {
  const { state } = app
  if (isInSidebar(app)) {
    widenPanel(app, by)
    return
  }
  if (!canResize(app)) {
    return
  }
  if (state.report.opened !== null) {
    notify(state, "A report has all the height. Only its width can change.")
    return
  }
  const { panelSizes } = state
  const change = state.focus === "sql" ? by : -by
  const contentRows = contentRowsOf(state, "sql")
  panelSizes.sizes = resizeSql(app.screen(), panelSizes.sizes, change, contentRows)
}

/** Gives every panel the size it has when nobody resizes it. A hidden sidebar stays hidden. */
export function resetPanelSizes({ state }: App): void {
  state.panelSizes.sizes = automaticSizes
}
