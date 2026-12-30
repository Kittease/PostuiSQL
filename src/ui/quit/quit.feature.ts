import type { Feature } from "../panel.ts"
import { askBeforeQuitting, unsavedOf } from "./quit.ts"

/** Keeps the interface open while quitting would lose something, and asks what to do with it. */
export const quitFeature: Feature = {
  start: (app) => {
    let isAgreed = false
    app.guardQuit(() => {
      const unsaved = unsavedOf(app.state)
      const { snippets, texts, changes, transaction } = unsaved
      if (isAgreed || (snippets.length + texts.length + changes === 0 && !transaction)) {
        return true
      }
      app.run(async () => {
        if (await askBeforeQuitting(app, unsaved)) {
          // Not `close`: the other guards have not been asked. They answer before `quit` returns.
          isAgreed = true
          app.quit()
          isAgreed = false
        }
      })
      return false
    })
  },
}
