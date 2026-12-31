// The keys that change the layout, and the file that keeps it in the state directory of the user. It
// has a file of its own: that of the last session belongs to a saved profile, and this does not.
import { join } from "node:path"
import type { Rect } from "tui"
import {
  mainArrangements,
  type PanelLayout,
  PanelLayoutError,
  type PanelSide,
  panelsIn,
  parsePanelLayout,
  type Services,
  withoutSizes,
  withPanelBeside,
  writePanelLayout,
} from "../../core/index.ts"
import { focusPanel, notify } from "../actions.ts"
import { displayKeys } from "../keymap/keys.ts"
import { arrangeMain, workOf } from "../layout.ts"
import type { App } from "../panel.ts"
import { contentRowsOf } from "../panels/index.ts"
import { numberOf } from "../place-layout.ts"
import { type Resized, resizeLayout } from "../resize-layout.ts"
import { mainPanels, type PanelId, sidebarPanels } from "../state.ts"
import {
  bringPanels,
  changeLayout,
  chosenLayout,
  hiddenPanels,
  hideLists,
  hidePanel,
  isShown,
  isSidebarHidden,
  panelsOut,
  showLists,
} from "./arrangement.ts"

/** The id of the action that hides the sidebar and shows it again. */
export const toggleSidebarAction = "panel.toggle-sidebar"

/** The file that holds the layout. */
export function panelSizesPath({ config }: Services): string {
  return join(config.directories.state, "panels.json")
}

/** The largest size that the line of a layout can have. */
const mostCells = 9999

/** A size of the file of v0.1.3, as the line of a layout has it. Empty for a value that is none. */
function sizeOf(value: unknown): string {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? `:${Math.min(value, mostCells)}`
    : ""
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

/** The layout of a line, or null when it has a mistake. */
function layoutOfLine(line: string): PanelLayout | null {
  try {
    return parsePanelLayout(line)
  } catch (error) {
    if (error instanceof PanelLayoutError) {
      return null
    }
    throw error
  }
}

/**
 * Reads the layout in the content of the file, which is the line in `layout`, or else the two sizes
 * of v0.1.3. Null when it has none: what is wrong counts as missing.
 */
export function parsePanelsFile(text: string): PanelLayout | null {
  const content = contentOfFile(text)
  if (content === null) {
    return null
  }
  const layout = typeof content.layout === "string" ? layoutOfLine(content.layout) : null
  const [lists, sql] = [sizeOf(content.sidebarColumns), sizeOf(content.sqlRows)]
  return layout ?? (lists + sql === "" ? null : layoutOfLine(`(1/2/3/4)${lists} | 5${sql}/6`))
}

/**
 * Reads the lists that were hidden together in the content of the file: those that its layout hides.
 * What is wrong counts as missing.
 */
export function parseHiddenLists(text: string, layout: PanelLayout): readonly number[] {
  const lists = contentOfFile(text)?.sidebar
  if (!Array.isArray(lists)) {
    return []
  }
  const hidden = panelsIn(layout, true)
  return sidebarPanels
    .map(numberOf)
    .filter((list) => hidden.includes(list) && lists.some((one: unknown) => one === list))
}

/** What the file holds: the line of the layout once the user changed it, and the hidden lists. */
function fileText(layout: PanelLayout | null, hiddenLists: readonly number[]): string {
  if (layout === null) {
    return "{}\n"
  }
  const lists = hiddenLists.length === 0 ? "" : `,"sidebar":[${hiddenLists.join(",")}]`
  return `{"layout":${JSON.stringify(writePanelLayout(layout))}${lists}}\n`
}

/** Moves the focus out of a panel that is hidden, to the one shown that had it last. */
function leaveHiddenPanel({ state }: App): void {
  if (!isShown(state, state.focus)) {
    focusPanel(state, state.recentPanels.find((id) => isShown(state, id)) ?? "results")
  }
}

/**
 * Gives the panels their layout of the last time, unless the user changed it meanwhile. A file that is
 * missing, damaged or cannot be read counts as none.
 */
export async function loadPanelSizes(app: App): Promise<void> {
  const { state, services } = app
  const { panelSizes } = state
  let text: string | null = null
  try {
    text = await services.files.readText(panelSizesPath(services))
  } catch {
    // The panels are as if nobody changed them.
  }
  const layout = text === null ? null : parsePanelsFile(text)
  const lists = text === null || layout === null ? [] : parseHiddenLists(text, layout)
  panelSizes.saved = fileText(layout, lists)
  panelSizes.loaded = true
  if (layout !== null && panelSizes.layout === null) {
    panelSizes.layout = layout
    panelSizes.hiddenLists = lists
    leaveHiddenPanel(app)
  }
}

/** Writes the file when it changed. The interface is closed by then: a failure is not told. */
export async function savePanelSizes({ state, services }: App): Promise<void> {
  const { panelSizes } = state
  const text = fileText(panelSizes.layout, panelSizes.hiddenLists)
  // Without having read the file, there is nothing to compare with.
  if (!panelSizes.loaded || text === panelSizes.saved) {
    return
  }
  panelSizes.saved = text
  try {
    await services.files.writeText(panelSizesPath(services), text, { private: true })
  } catch {
    // The panels have their layout of before the next time.
  }
}

/** Whether the panels can be resized now. Says why when they cannot. */
function canResize(app: App): boolean {
  const { state } = app
  if (state.zoomed) {
    notify(state, "A zoomed panel has all the room. Leave the zoom to resize it.")
    return false
  }
  return true
}

/** Whether some lists are shown, but the screen has no room for any of them. */
function isSidebarOut(app: App): boolean {
  const { state } = app
  const out = panelsOut(state, app.screen())
  const lists = sidebarPanels.filter((id) => isShown(state, id))
  return lists.length > 0 && lists.every((id) => out.includes(id))
}

/** Brings the lists that are shown, when the screen has no room for them. */
function bringLists({ state, screen }: App): void {
  bringPanels(
    state,
    screen(),
    sidebarPanels.map((id): PanelId => id),
  )
}

/**
 * Hides the lists that are shown, wherever they are, or shows those again with the sizes they had,
 * in place of other panels when there is no room for all. Says why when it cannot.
 */
export function toggleSidebar(app: App): void {
  const { state } = app
  if (state.zoomed) {
    notify(state, "A zoomed panel has all the room. Leave the zoom to hide or show the sidebar.")
  } else if (isSidebarHidden(state)) {
    showLists(state)
    bringLists(app)
  } else if (isSidebarOut(app)) {
    bringLists(app)
  } else if (mainPanels.some((id) => isShown(state, id))) {
    hideLists(state)
    leaveHiddenPanel(app)
  } else {
    notify(state, "Only the sidebar is shown. Show SQL with g5 or Results with g6 to hide it.")
  }
}

/** The first keys of an action, as they are written, or null when it has none. */
function keysOf({ keymap }: App, id: string): string | null {
  const binding = keymap.bindings().find(({ action }) => action === id)
  return binding === undefined ? null : displayKeys(binding.chords)
}

/** The keys that hide the sidebar and show it again, or the command when it has none. */
function toggleKeys(app: App): string {
  return keysOf(app, toggleSidebarAction) ?? ":sidebar"
}

/**
 * Hides the focused panel. Its neighbours take its room, and the focus goes to the panel shown that
 * had it before. Says how to show it again the first time, and why when it cannot be hidden.
 */
export function hideFocusedPanel(app: App): void {
  const { state } = app
  const { focus, panelSizes } = state
  if (state.zoomed) {
    notify(state, "A zoomed panel has all the room. Leave the zoom to hide it.")
    return
  }
  if (!hidePanel(state, focus)) {
    notify(state, "This is the only panel shown, so it stays. Show another one to hide it.")
    return
  }
  leaveHiddenPanel(app)
  const keys = keysOf(app, `panel.${focus}`)
  if (!panelSizes.toldHidden && keys !== null) {
    panelSizes.toldHidden = true
    notify(state, `Panel ${numberOf(focus)} is hidden. ${keys} shows it again.`)
  }
}

/** Moves a border of the focused panel, if it has one along a row or a column, and keeps the layout. */
function moveBorder(app: App, along: "row" | "column", by: number): Resized["border"] {
  const { state } = app
  const screen = app.screen()
  const { border, layout } = resizeLayout(
    chosenLayout(state),
    workOf(screen),
    {
      expanded: state.lastSidebar,
      hidden: [...hiddenPanels(state), ...panelsOut(state, screen)],
      contentRows: (id) => contentRowsOf(state, id),
    },
    { panel: state.focus, along, by },
  )
  if (border === "found") {
    changeLayout(state, layout)
  }
  return border
}

/** Says that the width of the focused panel cannot change, and how to get a neighbour back. */
function tellNoNeighbour(app: App): void {
  notify(
    app.state,
    isSidebarHidden(app.state)
      ? `The sidebar is hidden, so no width can change. ${toggleKeys(app)} shows it again.`
      : "No panel is on the left or the right of this one, so its width cannot change.",
  )
}

/** Makes the focused panel wider, or narrower when `by` is negative. */
export function widenPanel(app: App, by: number): void {
  if (canResize(app) && moveBorder(app, "row", by) !== "found") {
    tellNoNeighbour(app)
  }
}

/**
 * Makes the focused panel larger, or smaller when `by` is negative: taller, or else wider when no
 * panel is above or below it, or when its column is folded.
 */
export function growPanel(app: App, by: number): void {
  if (
    canResize(app) &&
    moveBorder(app, "column", by) !== "found" &&
    moveBorder(app, "row", by) !== "found"
  ) {
    tellNoNeighbour(app)
  }
}

/** Gives every panel the size it has when nobody resizes it. Each one stays where it is, or hidden. */
export function resetPanelSizes({ state }: App): void {
  changeLayout(state, withoutSizes(chosenLayout(state)))
}

/** Says that some panels left the screen, and how to go to them. */
function tellNoRoom(app: App): void {
  const { state } = app
  state.panelSizes.toldNoRoom = true
  const [first, last] = [keysOf(app, "panel.profiles"), keysOf(app, "panel.results")]
  notify(
    state,
    first === null || last === null
      ? "No room for every panel: going to one of the others shows it."
      : `No room for every panel: ${first} to ${last} show the others.`,
  )
}

/**
 * Tells once that the screen has no room for every panel. Only what is drawn tells: the terminal can
 * be made smaller, or a panel shown, at any time. The rows of a long message do not count: they come
 * back when it leaves.
 *
 * @param screen the one being drawn: `app.screen` is still the one before.
 */
export function followRoom(app: App, screen: Rect): void {
  const { state } = app
  const { loaded, toldNoRoom } = state.panelSizes
  if (loaded && !toldNoRoom && !state.zoomed && panelsOut(state, screen).length > 0) {
    app.run(async () => tellNoRoom(app))
  }
}

/** Whether SQL and Results are on the screen, to be placed. Says why when they are not. */
function canPlace({ state }: App): boolean {
  const refusal = state.zoomed
    ? "A zoomed panel has all the room. Leave the zoom to place SQL and Results."
    : state.report.opened !== null
      ? "A report hides SQL and Results. Close it to place them."
      : mainPanels.every((id) => isShown(state, id))
        ? null
        : "SQL or Results is hidden. Show it with g5 or g6 to place them."
  if (refusal !== null) {
    notify(state, refusal)
  }
  return refusal === null
}

/** Puts the focused panel, SQL or Results, on a side of the other one. Says why when it cannot. */
export function placePanel(app: App, side: PanelSide): void {
  const { state } = app
  const { focus } = state
  if (focus !== "sql" && focus !== "results") {
    notify(state, "The sidebar stays on the left. Go to SQL or Results to place them.")
  } else if (canPlace(app)) {
    const other = focus === "sql" ? "results" : "sql"
    const [moved, beside] = [numberOf(focus), numberOf(other)]
    changeLayout(state, withPanelBeside(chosenLayout(state), moved, beside, side))
    bringPanels(state, app.screen(), [other])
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
    changeLayout(state, arrangeMain(chosenLayout(state), arrangement))
  }
}
