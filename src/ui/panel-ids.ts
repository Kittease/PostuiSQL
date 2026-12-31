// The panels by their numbers. It imports no other module of the interface, because the state and
// the layout both need it when they load.
import { mainPanels, sidebarPanels } from "../generated/ids.ts"
import type { PanelId } from "./state.ts"

/** Every panel, in the order of the numbers. */
export const panelIds: readonly PanelId[] = [
  ...sidebarPanels.map((id): PanelId => id),
  ...mainPanels.map((id): PanelId => id),
]
