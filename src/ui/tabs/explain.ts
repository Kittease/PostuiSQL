import { putMessage } from "../draw.ts"
import type { ResultsTab } from "../panel.ts"

/** How the server runs the statement. */
export const explainTab: ResultsTab = {
  id: "explain",
  title: "Explain",
  draw: (area) => putMessage(area, "The query plan will appear here."),
}
