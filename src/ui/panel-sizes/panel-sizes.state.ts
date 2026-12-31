import { automaticSizes, type PanelSizes } from "../layout.ts"

/** The sizes of the panels, whether the sidebar is there, and what their file holds. */
export interface PanelSizesState {
  /** What the user chose, which `layoutOf` limits to what the screen has room for. */
  sizes: PanelSizes
  /** The sizes in the file, to write it only when they changed. */
  saved: PanelSizes
  /** Whether the main pane has the columns of the sidebar. Its width is kept meanwhile. */
  sidebarHidden: boolean
  /** Whether it is hidden in the file. */
  savedHidden: boolean
}

/** The sizes before their file is read. */
export function createPanelSizesState(): PanelSizesState {
  return {
    sizes: automaticSizes,
    saved: automaticSizes,
    sidebarHidden: false,
    savedHidden: false,
  }
}
