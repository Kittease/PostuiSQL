import { putMessage } from "../draw.ts"
import type { Panel } from "../panel.ts"

/** Panel 2: the schemas of the database and their tables. */
export const schemaPanel: Panel = {
  id: "schema",
  title: () => "Schema",
  draw: (area) => putMessage(area, "No tables yet"),
}
