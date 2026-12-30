import { putMessage } from "../draw.ts"
import type { ResultsTab } from "../panel.ts"

export const order = 50

/** The foreign keys from and to the open table. */
export const relationsTab: ResultsTab = {
  id: "relations",
  title: "Relations",
  appliesTo: (open) => open?.kind === "table",
  draw: (area) => putMessage(area, "The tables linked by foreign keys will appear here."),
}
