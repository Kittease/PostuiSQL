import { putMessage } from "../draw.ts"
import type { ResultsTab } from "../panel.ts"

export const order = 30

/** The rows as a chart. */
export const chartTab: ResultsTab = {
  id: "chart",
  title: "Chart",
  draw: (area) => putMessage(area, "The chart of the rows will appear here."),
}
