import type { RowSource } from "./projection.ts"

/** The tables that the rows of `state.grid` come from: the queued changes find their rows with them. */
export type SourcesState = readonly RowSource[]

/** No table, as long as nothing is open. */
export function createSourcesState(): SourcesState {
  return []
}
