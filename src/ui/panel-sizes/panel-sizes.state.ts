import type { PanelLayout } from "../../core/index.ts"

/** Where the panels are and how large, and what their file holds. */
export interface PanelSizesState {
  /** The layout as the user changed it, or null for the one PostuiSQL starts with. */
  layout: PanelLayout | null
  /**
   * The numbers of the lists that were hidden together, and are shown again together. One that the
   * layout shows again leaves it.
   */
  hiddenLists: readonly number[]
  /** Whether `:set layout.main` came after the last change of the user, which the file keeps. */
  settingWins: boolean
  /** What the file has, or would have, to write it only when that changed. */
  saved: string
  /** Whether the file was read, or cannot be. */
  loaded: boolean
  /** Whether the user was told that the screen has no room for the layout. */
  toldNoRoom: boolean
  /** Whether the user was told how to show a hidden panel again. */
  toldHidden: boolean
}

/** The layout before its file is read. */
export function createPanelSizesState(): PanelSizesState {
  return {
    layout: null,
    hiddenLists: [],
    settingWins: false,
    saved: "",
    loaded: false,
    toldNoRoom: false,
    toldHidden: false,
  }
}
