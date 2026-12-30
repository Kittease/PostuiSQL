import { putMessage } from "../draw.ts"
import type { Panel } from "../panel.ts"

/** Panel 3: the changes waiting to be applied. */
export const changesPanel: Panel = {
  id: "changes",
  title: () => "Changes",
  draw: (area) => putMessage(area, "Nothing queued"),
}
