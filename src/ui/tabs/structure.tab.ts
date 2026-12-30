import { putMessage } from "../draw.ts"
import type { ResultsTab } from "../panel.ts"

export const order = 20

/** How the open table is made. */
export const structureTab: ResultsTab = {
  id: "structure",
  title: "Structure",
  appliesTo: (open) => open?.kind === "table",
  draw: (area) => putMessage(area, "The columns, keys and indexes of the table will appear here."),
}
