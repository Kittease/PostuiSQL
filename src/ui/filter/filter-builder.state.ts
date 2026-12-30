import type { FilterBuilder } from "./builder.ts"

/** The list of the conditions, while the user changes it. */
export type FilterBuilderState = FilterBuilder | null

/** The list is closed when the app starts. */
export function createFilterBuilderState(): FilterBuilderState {
  return null
}
