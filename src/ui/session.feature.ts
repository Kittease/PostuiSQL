import type { Feature } from "./panel.ts"
import { endSession } from "./session.ts"

/** Ends the work that is running and the connection with their workspace, so that the program ends. */
export const sessionFeature: Feature = {
  close: (app) => {
    for (const task of app.state.busy) {
      task.cancel?.()
    }
    app.run(() => endSession(app.state))
  },
}
