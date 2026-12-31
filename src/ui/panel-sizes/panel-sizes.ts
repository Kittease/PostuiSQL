// The sizes and the places that the user gave to the panels and whether the sidebar is hidden, kept in
// the state directory of the user. They have a file of their own: that of the last session belongs to a saved
// profile, and these do not.
import { join } from "node:path"
import { type MainArrangement, mainArrangements, type Services } from "../../core/index.ts"
import { focusPanel, notify } from "../actions.ts"
import { displayKeys } from "../keymap/keys.ts"
import {
  automaticSizes,
  type PanelSizes,
  resizeSidebar,
  resizeSql,
  resizeSqlColumns,
} from "../layout.ts"
import type { App } from "../panel.ts"
import { contentRowsOf } from "../panels/index.ts"
import { mainPanels, sidebarPanels } from "../state.ts"
import { isSideBySide, lacksRoom } from "./arrangement.ts"
import type { PanelSizesState } from "./panel-sizes.state.ts"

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

/** How SQL and Results are placed, as the file has it. */
interface PlacesInFile {
  readonly arrangement: MainArrangement | null
  readonly resultsFirst: boolean
  readonly sqlColumns: number | null
}

/** Reads the places of SQL and Results in the content of the file. A wrong value counts as none. */
export function parsePlaces(text: string): PlacesInFile {
  const content = contentOfFile(text)
  return {
    arrangement: mainArrangements.find((one) => one === content?.main) ?? null,
    resultsFirst: content?.resultsFirst === true,
    sqlColumns: sizeOf(content?.sqlColumns),
  }
}

/** What the file holds. Besides the two sizes, it only has what the user changed. */
function fileText(sizes: PanelSizes, sidebarHidden: boolean, places: PlacesInFile): string {
  const { arrangement, resultsFirst, sqlColumns } = places
  const fields = [`"sidebarColumns":${sizes.sidebarColumns}`, `"sqlRows":${sizes.sqlRows}`]
  if (sqlColumns !== null) {
    fields.push(`"sqlColumns":${sqlColumns}`)
  }
  if (sidebarHidden) {
    fields.push('"sidebarHidden":true')
  }
  if (arrangement !== null) {
    fields.push(`"main":"${arrangement}"`)
  }
  if (resultsFirst) {
    fields.push('"resultsFirst":true')
  }
  return `{${fields.join(",")}}\n`
}

/** What the file would hold if it was written now. */
function currentText(panelSizes: PanelSizesState): string {
  const { sizes, sidebarHidden, arrangement, resultsFirst, sqlColumns } = panelSizes
  return fileText(sizes, sidebarHidden, { arrangement, resultsFirst, sqlColumns })
}

function isSame(one: PanelSizes, other: PanelSizes): boolean {
  return one.sidebarColumns === other.sidebarColumns && one.sqlRows === other.sqlRows
}

/** Hides the sidebar. The panel of the main pane that had the focus last takes it from there. */
function hideSidebar(app: App): void {
  const { state } = app
  state.panelSizes.sidebarHidden = true
  if (isInSidebar(app)) {
    const main = state.recentPanels.find((id) => mainPanels.some((one) => one === id))
    focusPanel(state, main ?? "results")
  }
}

/**
 * Gives the panels their sizes and their places of the last time, unless the user changed them
 * meanwhile, and hides the sidebar if it was. A file that is missing, damaged or cannot be read
 * counts as none.
 */
export async function loadPanelSizes(app: App): Promise<void> {
  const { state, services } = app
  const { panelSizes } = state
  panelSizes.saved = currentText(panelSizes)
  let text: string | null = null
  try {
    text = await services.files.readText(panelSizesPath(services))
  } catch {
    // The panels are as if nobody changed them.
  }
  if (text !== null) {
    const sizes = parsePanelSizes(text)
    const isHidden = parseSidebarHidden(text)
    const places = parsePlaces(text)
    panelSizes.saved = fileText(sizes, isHidden, places)
    if (isSame(panelSizes.sizes, automaticSizes)) {
      panelSizes.sizes = sizes
    }
    panelSizes.sqlColumns ??= places.sqlColumns
    if (panelSizes.arrangement === null) {
      panelSizes.arrangement = places.arrangement
      panelSizes.resultsFirst = places.resultsFirst
    }
    if (isHidden) {
      hideSidebar(app)
    }
  }
  panelSizes.loaded = true
}

/** Writes the file when it changed. The interface is closed by then: a failure is not told. */
export async function savePanelSizes({ state, services }: App): Promise<void> {
  const text = currentText(state.panelSizes)
  if (text === state.panelSizes.saved) {
    return
  }
  state.panelSizes.saved = text
  try {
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

/** The keys that hide the sidebar and show it again, or the command when it has none. */
function toggleKeys({ keymap }: App): string {
  const toggle = keymap.bindings().find(({ action }) => action === toggleSidebarAction)
  return toggle === undefined ? ":sidebar" : displayKeys(toggle.chords)
}

/** Says that the width of the main pane cannot change, and how to get the sidebar back. */
function tellHidden(app: App): void {
  const keys = toggleKeys(app)
  notify(app.state, `The sidebar is hidden, so no width can change. ${keys} shows it again.`)
}

/**
 * Makes the focused panel wider, or narrower when `by` is negative. Between SQL and Results side by
 * side, their border moves, and otherwise that of the sidebar.
 */
export function widenPanel(app: App, by: number): void {
  if (!canResize(app)) {
    return
  }
  const { state } = app
  const { panelSizes } = state
  const { sizes, sidebarHidden, sqlColumns } = panelSizes
  const screen = app.screen()
  const inSidebar = isInSidebar(app)
  const sideBySide = isSideBySide(state, screen.columns)
  if (sideBySide && !inSidebar) {
    const change = state.focus === "sql" ? by : -by
    panelSizes.sqlColumns = resizeSqlColumns(screen, sizes, sidebarHidden, sqlColumns, change)
  } else if (sidebarHidden) {
    tellHidden(app)
  } else {
    panelSizes.sizes = resizeSidebar(screen, sizes, inSidebar ? by : -by, sideBySide)
  }
}

/**
 * Makes the focused panel larger, or smaller when `by` is negative: SQL and Results in height, or in
 * width when they are side by side and have all the height, and a panel of the sidebar in width,
 * since the heights there follow the focus and the content.
 */
export function growPanel(app: App, by: number): void {
  const { state } = app
  if (isInSidebar(app) || isSideBySide(state, app.screen().columns)) {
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

/**
 * Gives every panel the size it has when nobody resizes it. A hidden sidebar stays hidden, and SQL
 * and Results stay where they are.
 */
export function resetPanelSizes({ state }: App): void {
  state.panelSizes.sizes = automaticSizes
  state.panelSizes.sqlColumns = null
}

/** Says that SQL and Results are stacked for want of room, and how to make some. */
function tellNoRoom(app: App): void {
  const { state } = app
  state.panelSizes.toldNoRoom = true
  // They always fit without the sidebar: this is only for a screen that shows it.
  notify(state, `Too narrow to put SQL beside Results. ${toggleKeys(app)} hides the sidebar.`)
}

/**
 * Tells once that SQL and Results are stacked for want of room, on a screen of that many columns.
 * Only what is drawn tells: the terminal can be made narrower, or the sidebar shown, at any time.
 */
export function followRoom(app: App, columns: number): void {
  const { state } = app
  const { loaded, toldNoRoom } = state.panelSizes
  if (loaded && !toldNoRoom && !state.zoomed && lacksRoom(state, columns)) {
    app.run(async () => tellNoRoom(app))
  }
}

/** Whether SQL and Results are on the screen, to be placed. Says why when they are not. */
function canPlace({ state }: App): boolean {
  if (state.zoomed) {
    notify(state, "A zoomed panel has all the room. Leave the zoom to place SQL and Results.")
    return false
  }
  if (state.report.opened !== null) {
    notify(state, "A report hides SQL and Results. Close it to place them.")
    return false
  }
  return true
}

function place(app: App, arrangement: MainArrangement, resultsFirst: boolean): void {
  const { panelSizes } = app.state
  panelSizes.arrangement = arrangement
  panelSizes.resultsFirst = resultsFirst
  panelSizes.settingWins = false
  if (lacksRoom(app.state, app.screen().columns)) {
    tellNoRoom(app)
  }
}

/**
 * Puts the focused panel of the main pane first, on the left or above, or last, and the other one on
 * the other side. Says why when it cannot, as from the sidebar.
 */
export function placePanel(app: App, arrangement: MainArrangement, first: boolean): void {
  const { state } = app
  if (isInSidebar(app)) {
    notify(state, "The sidebar stays on the left. Go to SQL or Results to place them.")
  } else if (canPlace(app)) {
    place(app, arrangement, (state.focus === "results") === first)
  }
}

/** Puts SQL and Results side by side or stacked, by the name of the arrangement, in their order. */
export function arrangePanels(app: App, name: string): void {
  const { state } = app
  const arrangement = mainArrangements.find((one) => one === name)
  if (arrangement === undefined) {
    const known = mainArrangements.map((one) => `:layout ${one}`).join(" or ")
    notify(state, `There is no layout "${name}". Type ${known}.`, "error")
  } else if (canPlace(app)) {
    place(app, arrangement, state.panelSizes.resultsFirst)
  }
}
