import type { Feature } from "../panel.ts"
import { activeTab } from "../tabs/index.ts"
import { followStructure } from "./structure.ts"

/** Reads what the Structure tab shows once it is on the screen, as the grid does for its rows. */
export const structureFeature: Feature = {
  draw: (_, app) => {
    if (activeTab(app.state).id === "structure") {
      followStructure(app)
    }
  },
}
