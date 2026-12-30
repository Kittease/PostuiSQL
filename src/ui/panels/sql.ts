import { putMessage } from "../draw.ts"
import type { Panel } from "../panel.ts"
import type { AppState } from "../state.ts"

function title({ open }: AppState): string {
  if (open === null) {
    return "SQL"
  }
  return `SQL · ${open.kind === "table" ? open.relation.name : open.title}`
}

/** Panel 5: the statement that produced the rows of the results panel. */
export const sqlPanel: Panel = {
  id: "sql",
  name: "SQL",
  title,
  draw: (area) => putMessage(area, "The SQL statement will appear here."),
}
