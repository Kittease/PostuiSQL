import type { Feature } from "../panel.ts"
import { followConnection } from "../session.ts"
import { closeReport } from "./report.state.ts"
import { followReport, refreshDue } from "./report.ts"

/**
 * Runs the report that is open on each new connection, and stops it with its workspace. A refresh whose
 * time came while it was behind is made when it is shown.
 */
export const reportFeature: Feature = {
  open: (app) => followConnection(app.state, () => followReport(app)),
  show: (app) => {
    const { opened } = app.state.report
    if (opened?.isDue === true) {
      refreshDue(app, opened)
    }
  },
  close: ({ state }) => closeReport(state),
}
