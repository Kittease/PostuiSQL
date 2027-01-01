import { defaultLayoutName, type PanelLayout } from "../../core/index.ts"
import type { LayoutMessage } from "./say.ts"

/** The panels stay where they are when another connection is shown. */
export const shared = true

/** Where the panels are and how large, and what their file holds. */
export interface PanelSizesState {
  /**
   * The name of the layout that the user chose. One that no file has counts as `default`, and is
   * kept: another repository can have it.
   */
  name: string
  /** The layout as the user changed it, or null for the one with the name. */
  layout: PanelLayout | null
  /**
   * The numbers of the lists that were hidden together, and are shown again together. One that the
   * layout shows again leaves it.
   */
  hiddenLists: readonly number[]
  /** What the file has, or would have, to write it only when that changed. */
  saved: string
  /** Whether the file was read, or cannot be. */
  loaded: boolean
  /** Whether the user was told that the screen has no room for the layout. */
  toldNoRoom: boolean
  /** Whether the user was told how to show a hidden panel again. */
  toldHidden: boolean
  /** The id of the last message about a layout, which the next one replaces. 0 before the first. */
  toldLayout: number
  /** The messages about the layout that can still be in the status line. */
  said: readonly LayoutMessage[]
}

/** The layout before its file is read. */
export function createPanelSizesState(): PanelSizesState {
  return {
    name: defaultLayoutName,
    layout: null,
    hiddenLists: [],
    saved: "",
    loaded: false,
    toldNoRoom: false,
    toldHidden: false,
    toldLayout: 0,
    said: [],
  }
}
