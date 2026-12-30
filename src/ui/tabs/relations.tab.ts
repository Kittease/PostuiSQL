import type { ResultsTab } from "../panel.ts"
import { drawRelations, relationsFooter } from "../relations/draw.ts"
import { focusedBox, relationsComponent } from "../relations/relations.ts"

export const order = 50

/** The foreign keys from and to the open table. */
export const relationsTab: ResultsTab = {
  id: "relations",
  title: "Relations",
  appliesTo: (open) => open?.kind === "table",
  footer: relationsFooter,
  component: (state) => (focusedBox(state) === null ? null : relationsComponent),
  draw: drawRelations,
}
