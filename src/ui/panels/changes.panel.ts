import { putMessage } from "../draw.ts"
import type { Panel } from "../panel.ts"

export const place = "sidebar"
export const order = 30

/** Panel 3: the changes waiting to be applied. */
export const changesPanel: Panel = {
  id: "changes",
  name: "Changes",
  draw: (area) => putMessage(area, "Nothing queued"),
}
