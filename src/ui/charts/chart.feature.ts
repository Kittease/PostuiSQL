import type { Feature } from "../panel.ts"
import { activeTab } from "../tabs/index.ts"
import { dropChartRows, readChartRows } from "./current.ts"

/**
 * Reads the rows of the Chart tab once it is on the screen, and again after each run: what is drawn
 * is the only thing that tells when.
 */
export const chartFeature: Feature = {
  draw: (_, app) => {
    dropChartRows(app.state)
    if (activeTab(app.state).id === "chart") {
      readChartRows(app)
    }
  },
}
