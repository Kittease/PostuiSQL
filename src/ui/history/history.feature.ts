import type { Feature } from "../panel.ts"
import { followConnection } from "../session.ts"
import { drawHistory } from "./draw.ts"
import { closeHistory } from "./history.ts"

/** The history, over the panels. It gets the keys as a search that is typed. */
export const historyFeature: Feature = {
  start: ({ state }) => {
    // The list is the one of the profile that was left.
    followConnection(state, () => {
      if (state.history.picker !== null) {
        closeHistory(state)
      }
    })
  },
  draw: (screen, { state, services }) => {
    if (state.history.picker !== null) {
      drawHistory(screen, state.history.picker, services.clock.now())
    }
  },
}
