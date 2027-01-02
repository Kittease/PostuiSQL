import type { Focus } from "../keymap/keymap.ts"
import type { Feature } from "../panel.ts"
import { describeProfile } from "../profile-name.ts"
import { reviewComponent } from "../review/review.ts"
import { followConnection } from "../session.ts"
import { drawStructureReview } from "./draw.ts"
import { structureReviewComponent } from "./structure-review.ts"

/** In the review of the queue, for the keys that scroll and the one that cancels. */
const reviewing: Focus = {
  component: structureReviewComponent,
  around: reviewComponent,
  modal: true,
}

/** The SQL that changes a table, over the panels. While it is open, the panels get no key. */
export const structureReviewFeature: Feature = {
  start: ({ state }) => {
    // It was made for the tables of the connection, and goes with it.
    followConnection(state, () => {
      state.structureReview = null
    })
  },
  draw: (screen, { state }) => {
    if (state.structureReview !== null) {
      drawStructureReview(screen, state.structureReview, describeProfile(state) ?? "the server")
    }
  },
  focus: ({ structureReview }) => (structureReview === null ? null : reviewing),
}
