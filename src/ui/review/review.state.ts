import type { Review } from "./review.ts"

/** The SQL of the queued changes, while the user reviews it. */
export type ReviewState = Review | null

/** Nothing is reviewed when the app starts. */
export function createReviewState(): ReviewState {
  return null
}
