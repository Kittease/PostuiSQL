import type { Feature } from "../panel.ts"
import { closeCompletion, completionFocus, shownPopup } from "./completion.ts"
import { drawCompletion } from "./completion-view.ts"

/** Below the other features: what opens over the panels also hides the suggestions. */
export const order = 10

/** The suggestions next to the cursor of the SQL editor, which still gets what is typed. */
export const completionFeature: Feature = {
  draw: (screen, { state }) => {
    const popup = shownPopup(state)
    if (popup !== null) {
      drawCompletion(screen, popup)
    }
  },
  // As for a menu, a click anywhere only closes the list: it covers what is behind it.
  click: ({ state }) => {
    const isShown = shownPopup(state) !== null
    if (isShown) {
      closeCompletion(state)
    }
    return isShown
  },
  focus: (state) => (shownPopup(state) === null ? null : completionFocus),
}
