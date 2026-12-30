import type { Focus } from "../keymap/keymap.ts"
import type { Feature } from "../panel.ts"
import { describeProfile } from "../profile-name.ts"
import { followConnection } from "../session.ts"
import { drawReview } from "./draw.ts"
import { failedComponent, reviewComponent } from "./review.ts"

const reviewing: Focus = { component: reviewComponent, modal: true }
const failed: Focus = { component: failedComponent, around: reviewComponent, modal: true }

/** The SQL of the queued changes, over the panels. While it is open, the panels get no key. */
export const reviewFeature: Feature = {
  start: ({ state }) => {
    // The changes are about the database of the connection: they go with it.
    followConnection(state, () => {
      state.review = null
    })
  },
  draw: (screen, { state }) => {
    if (state.review !== null) {
      drawReview(screen, state.review, describeProfile(state) ?? "the server")
    }
  },
  focus: ({ review }) => (review === null ? null : review.failure === null ? reviewing : failed),
}
