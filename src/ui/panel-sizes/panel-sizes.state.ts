import type { MainArrangement } from "../../core/index.ts"
import { automaticSizes, type PanelSizes } from "../layout.ts"

/** The sizes and the places of the panels, and what their file holds. */
export interface PanelSizesState {
  /** What the user chose, which `layoutOf` limits to what the screen has room for. */
  sizes: PanelSizes
  /** Whether the main pane has the columns of the sidebar. Its width is kept meanwhile. */
  sidebarHidden: boolean
  /** How the user placed SQL and Results, or null to follow `layout.main`. */
  arrangement: MainArrangement | null
  /** Whether Results is on the left of SQL, or above it. */
  resultsFirst: boolean
  /** The width of SQL when Results is next to it, or null for half of the main pane. */
  sqlColumns: number | null
  /** Whether `:set layout.main` came after the last choice of the user, which the file keeps. */
  settingWins: boolean
  /** What the file has, or would have, to write it only when that changed. */
  saved: string
  /** Whether the file was read, or cannot be. */
  loaded: boolean
  /** Whether the user was told that the screen has no room for SQL and Results side by side. */
  toldNoRoom: boolean
}

/** The sizes before their file is read. */
export function createPanelSizesState(): PanelSizesState {
  return {
    sizes: automaticSizes,
    sidebarHidden: false,
    arrangement: null,
    resultsFirst: false,
    sqlColumns: null,
    settingWins: false,
    saved: "",
    loaded: false,
    toldNoRoom: false,
  }
}
