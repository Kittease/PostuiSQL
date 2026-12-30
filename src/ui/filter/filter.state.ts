import type { Chip } from "./chips.ts"

/** A statement that was written in the SQL panel in place of that of the rows. */
export interface WrittenStatement {
  readonly sql: string
  /** The statement of the rows that were on the screen then. */
  readonly rows: string
}

/** The filters and the sort that the keys of the grid and `:where` write in the SQL panel. Each buffer has its own. */
export interface FilterState {
  /** Those of the statement whose rows are on the screen, whoever wrote them. */
  chips: readonly Chip[]
  /**
   * The last one, or null. While the rows have not changed, it did not run or it failed: the next
   * keys then change it.
   */
  written: WrittenStatement | null
  /** For each statement that was written, the one there was before the first change. */
  readonly originals: Map<string, string>
}

/** Before any filter. */
export function createFilterState(): FilterState {
  return { chips: [], written: null, originals: new Map<string, string>() }
}
