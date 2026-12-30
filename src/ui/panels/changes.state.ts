import type { Change } from "../../core/index.ts"
import { createList, type ListState } from "../components/list.ts"

/** The queued changes, as the third panel lists them. */
export interface ChangesState {
  /** One row for each change, below the name of its table. Read it with `changesList`. */
  readonly list: ListState
  /** What each row is about, in the same order: null for the name of a table. */
  items: readonly (Change | null)[]
  /** The revision of the queue that the list shows. */
  revision: number
  /** Which reading of the tables it was made with. */
  catalog: number
}

/** The list before anything is queued. */
export function createChangesState(): ChangesState {
  return { list: createList(), items: [], revision: 0, catalog: 0 }
}
