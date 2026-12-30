import type { Feature } from "./panel.ts"
import { endSession } from "./session.ts"

/** Ends the work that is running and the connection with the interface, so that the program ends. */
export const sessionFeature: Feature = {
  stop: (app) => {
    for (const task of app.state.busy) {
      task.cancel?.()
    }
    app.run(() => endSession(app.state))
  },
}
