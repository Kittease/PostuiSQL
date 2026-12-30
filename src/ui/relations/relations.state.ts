import type { RelationRef } from "../../core/index.ts"
import type { RelationsLayout } from "../../db/relations-layout.ts"

/** The diagram as it was drawn last. */
export interface Diagram {
  /** What it was laid out for: another text means that it has to be laid out again. */
  readonly input: string
  /** The table in the middle. */
  readonly center: RelationRef
  readonly layout: RelationsLayout
}

/** The Relations tab. */
export interface RelationsState {
  /** The `relationKey` of the open table that the other fields are about, or an empty string. */
  open: string
  /** The table the user put in the centre, or null for the open one. */
  center: RelationRef | null
  /** How many foreign keys away from the centre a table can be. */
  depth: number
  /** The `relationKey` of the box with the focus, or an empty string for the centre. */
  focused: string
  /** Null until it is drawn, and while there is nothing to draw. */
  diagram: Diagram | null
}

/** The tab before a table is open. */
export function createRelationsState(): RelationsState {
  return { open: "", center: null, depth: 1, focused: "", diagram: null }
}
