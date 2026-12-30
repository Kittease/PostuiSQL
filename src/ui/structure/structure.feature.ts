import type { Feature } from "../panel.ts"
import { activeTab } from "../tabs/index.ts"
import { followStructure } from "./structure.ts"

/** Reads what the Structure tab shows once it is on the screen, as the grid does for its rows. */
export const structureFeature: Feature = {
  draw: (_, app) => {
    const { state } = app
    // A report takes the place of the tabs.
    if (state.report.opened === null && activeTab(state).id === "structure") {
      followStructure(app)
    }
  },
}
