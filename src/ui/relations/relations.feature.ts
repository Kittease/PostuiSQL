import type { Feature } from "../panel.ts"
import { followOpenTable } from "./relations.ts"

/**
 * Forgets the centre and the depth as soon as another table is open, also while another tab is
 * shown: a table that is opened again later starts in the centre.
 */
export const relationsFeature: Feature = {
  draw: (_screen, { state }) => followOpenTable(state),
}
