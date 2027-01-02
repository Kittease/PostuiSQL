// The key that opens the review of the queue, and those that work while it is open.
import { cancelBusy } from "../busy.ts"
import { scrollActions } from "../detail/scroll-keys.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import {
  applyReview,
  closeReview,
  failedComponent,
  goToFailedChange,
  openReview,
  type Review,
  reviewComponent,
} from "./review.ts"

/** Before the other keys of the Changes panel, so that its hint is the first one. */
export const order = 90

/** The actions of the review. */
export function reviewActions(app: App): readonly Action[] {
  const { state } = app
  const withReview = (run: (review: Review) => void) => () => {
    if (state.review !== null) {
      run(state.review)
    }
  }
  const isIdle = () => state.review?.applying === false
  return [
    {
      id: "queue.review",
      description: "review the SQL and apply the changes",
      hint: { label: "review and apply" },
      bindings: [{ context: "panel:changes", keys: "a" }],
      edits: true,
      run: () => openReview(app),
    },
    {
      id: "review.go-to-change",
      description: "go to the change that failed",
      hint: {
        label: "go to the change",
        when: () => (state.review?.failure?.change ?? null) !== null,
      },
      bindings: [{ context: `component:${failedComponent}`, keys: "enter" }],
      run: withReview((review) => goToFailedChange(app, review)),
    },
    {
      id: "review.apply",
      description: "apply the changes in one transaction",
      hint: { label: "apply", when: isIdle },
      bindings: [
        { context: `component:${reviewComponent}`, keys: "enter" },
        // Another key once it failed, so that Enter pressed twice does not write.
        { context: `component:${failedComponent}`, keys: "a" },
      ],
      edits: true,
      run: withReview((review) => applyReview(app, review)),
    },
    ...scrollActions({
      component: reviewComponent,
      noun: "the review",
      // That of a change of structure is drawn in the same box, and has the same keys.
      current: () => state.review?.scroll ?? state.structureReview?.script.scroll ?? null,
    }),
    {
      id: "review.close",
      description: "close the review, or cancel what it runs",
      hint: { label: "close", pinned: true, when: isIdle },
      bindings: [
        { context: `component:${reviewComponent}`, keys: "escape" },
        { context: `component:${reviewComponent}`, keys: "q" },
      ],
      run: withReview((review) => {
        if (review.applying) {
          cancelBusy(state)
        } else {
          closeReview(app, review)
        }
      }),
    },
  ]
}
