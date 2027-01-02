import { contentOf } from "../buffers/buffers.ts"
import type { Feature } from "../panel.ts"
import { activeTab } from "../tabs/index.ts"
import { readOutdated } from "./run.ts"

/** Reads the rows again when their table changed, and stops reading once their workspace has closed. */
export const runFeature: Feature = {
  draw: (_, app) => {
    const { state } = app
    // A report takes the place of the tabs.
    if (state.report.opened === null && activeTab(state).id === "results") {
      readOutdated(app)
    }
  },
  // A count that runs would keep the server busy, and the program open.
  close: ({ state }) => {
    for (const buffer of state.buffers.list) {
      contentOf(state, buffer).grid?.close()
    }
  },
}
