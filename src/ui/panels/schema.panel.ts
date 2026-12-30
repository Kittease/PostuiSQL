import { putMessage } from "../draw.ts"
import type { Panel } from "../panel.ts"

export const place = "sidebar"
export const order = 20

/** Panel 2: the schemas of the database and their tables. */
export const schemaPanel: Panel = {
  id: "schema",
  name: "Schema",
  draw: (area) => putMessage(area, "No tables yet"),
}
