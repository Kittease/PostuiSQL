import { drawHelp } from "./help.ts"
import type { Feature } from "./panel.ts"

/** Above the other features. Only a dialog is drawn over it. */
export const order = 1000

/** The list of keys over the panels. `focusOf` gives it the keys before any other feature. */
export const helpFeature: Feature = {
  draw: (screen, app) => {
    if (app.state.help !== null) {
      drawHelp(screen, app)
    }
  },
}
