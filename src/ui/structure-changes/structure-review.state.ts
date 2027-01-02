import type { StructureReview } from "./structure-review.ts"

/** The SQL that changes a table, while the user reviews it. */
export type StructureReviewState = StructureReview | null

/** Nothing is reviewed when the app starts. */
export function createStructureReviewState(): StructureReviewState {
  return null
}
