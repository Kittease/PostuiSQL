import { putMessage } from "../draw.ts"
import type { ResultsTab } from "../panel.ts"

/** The rows of the statement. */
export const resultsTab: ResultsTab = {
  id: "results",
  title: "Results",
  draw: (area) => putMessage(area, "The rows will appear here."),
}
