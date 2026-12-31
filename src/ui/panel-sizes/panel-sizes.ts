// The sizes that the user gave to the panels, kept in the state directory of the user. They have a
// file of their own: that of the last session belongs to a saved profile, and these do not.
import { join } from "node:path"
import type { Services } from "../../core/index.ts"
import { notify } from "../actions.ts"
import { automaticSizes, type PanelSizes, resizeSidebar, resizeSql } from "../layout.ts"
import type { App } from "../panel.ts"
import { contentRowsOf } from "../panels/index.ts"
import { sidebarPanels } from "../state.ts"

/** The file that holds the sizes. */
export function panelSizesPath({ config }: Services): string {
  return join(config.directories.state, "panels.json")
}

function sizeOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null
}

/** Reads the content of the file. What is not a size counts as none. */
export function parsePanelSizes(text: string): PanelSizes {
  let content: unknown
  try {
    content = JSON.parse(text)
  } catch {
    return automaticSizes
  }
  if (typeof content !== "object" || content === null) {
    return automaticSizes
  }
  const sizes = content as Record<string, unknown>
  return { sidebarColumns: sizeOf(sizes.sidebarColumns), sqlRows: sizeOf(sizes.sqlRows) }
}

function isSame(one: PanelSizes, other: PanelSizes): boolean {
  return one.sidebarColumns === other.sidebarColumns && one.sqlRows === other.sqlRows
}

/**
 * Gives the panels their sizes of the last time, unless the user resized one meanwhile. A file that
 * is missing, damaged or cannot be read counts as none.
 */
export async function loadPanelSizes({ state, services }: App): Promise<void> {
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
  }
}

/** Writes the sizes when they changed. The interface is closed by then: a failure is not told. */
export async function savePanelSizes({ state, services }: App): Promise<void> {
  const { sizes, saved } = state.panelSizes
  if (isSame(sizes, saved)) {
    return
  }
  state.panelSizes.saved = sizes
  try {
    const text = `${JSON.stringify(sizes)}\n`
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

/** Makes the focused panel wider, or narrower when `by` is negative. */
export function widenPanel(app: App, by: number): void {
  if (canResize(app)) {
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

/** Gives every panel the size it has when nobody resizes it. */
export function resetPanelSizes({ state }: App): void {
  state.panelSizes.sizes = automaticSizes
}
