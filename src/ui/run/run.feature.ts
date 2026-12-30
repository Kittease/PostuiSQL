import { contentOf } from "../buffers/buffers.ts"
import { confirm } from "../components/dialog.ts"
import type { App, Feature } from "../panel.ts"
import { hasOpenTransaction } from "../session.ts"

/** Asks before leaving with a transaction open, then rolls it back and quits. */
async function askBeforeQuitting(app: App): Promise<void> {
  const agreed = await confirm(app, {
    title: "Quit",
    message: "A transaction is open. Quitting rolls it back: run COMMIT first to keep its changes.",
    yes: "Roll back and quit",
    no: "Stay",
    danger: true,
  })
  const { connection } = app.state.session
  if (agreed && connection !== null) {
    await connection.cancel()
    await connection.query("ROLLBACK")
    // Not `close`: the other guards have not been asked.
    app.quit()
  }
}

/**
 * Keeps the interface open while a transaction is, and asks what to do with it. Stops reading the
 * rows once the interface has closed.
 */
export const runFeature: Feature = {
  start: (app) => {
    app.guardQuit(() => {
      if (!hasOpenTransaction(app.state)) {
        return true
      }
      app.run(() => askBeforeQuitting(app))
      return false
    })
  },
  // A count that runs would keep the server busy, and the program open.
  stop: ({ state }) => {
    for (const buffer of state.buffers.list) {
      contentOf(state, buffer).grid?.close()
    }
  },
}
