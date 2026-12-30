import { putMessage } from "../draw.ts"
import type { Panel } from "../panel.ts"

/** Panel 4: the snippets and reports of both scopes. */
export const queriesPanel: Panel = {
  id: "queries",
  title: () => "Queries & reports",
  draw: (area) => putMessage(area, "No queries yet"),
}
