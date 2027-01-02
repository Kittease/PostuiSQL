// The keys of the review of a change of structure. Those that scroll it are the ones of the review of
// the queue, which is around it.
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import {
  copyStructureReview,
  editStructureReview,
  leaveStructureReview,
  runStructureReview,
  type StructureReview,
  structureReviewComponent,
} from "./structure-review.ts"

/** Before the review of the queue, so that its own hints come first. */
export const order = 89

const context = `component:${structureReviewComponent}` as const

/** The actions of the review of a change of structure. */
export function structureReviewActions(app: App): readonly Action[] {
  const { state } = app
  const withReview = (run: (app: App, review: StructureReview) => void) => () => {
    if (state.structureReview !== null) {
      run(app, state.structureReview)
    }
  }
  const isReady = () => state.structureReview?.ready === true
  const isWritten = () =>
    state.structureReview?.running === false && state.structureReview.plan !== null
  return [
    {
      id: "structure-review.run",
      description: "run the SQL that changes the table",
      hint: { label: "run", when: isReady },
      bindings: [{ context, keys: "enter" }],
      edits: true,
      run: withReview(runStructureReview),
    },
    {
      id: "structure-review.edit",
      description: "put the SQL in the SQL panel, to change it by hand",
      hint: { label: "edit in the SQL panel", when: isWritten },
      bindings: [{ context, keys: "e" }],
      run: withReview(editStructureReview),
    },
    {
      id: "structure-review.copy",
      description: "copy the SQL",
      hint: { label: "copy", when: isWritten },
      bindings: [{ context, keys: "y" }],
      run: withReview(copyStructureReview),
    },
    {
      id: "structure-review.close",
      description: "go back to the form, or cancel what runs",
      hint: {
        label: "back",
        pinned: true,
        when: () => state.structureReview?.running === false,
      },
      bindings: [
        { context, keys: "escape" },
        { context, keys: "q" },
      ],
      run: withReview(leaveStructureReview),
    },
  ]
}
