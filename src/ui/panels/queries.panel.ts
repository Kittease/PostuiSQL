import { putMessage } from "../draw.ts"
import type { Panel } from "../panel.ts"

export const place = "sidebar"
export const order = 40

/** Panel 4: the snippets and reports of both scopes. */
export const queriesPanel: Panel = {
  id: "queries",
  name: "Queries & reports",
  draw: (area) => putMessage(area, "No queries yet"),
}
