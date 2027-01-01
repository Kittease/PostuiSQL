import type { Feature } from "../panel.ts"
import { followConnection } from "../session.ts"
import { closeReport } from "./report.state.ts"
import { followReport } from "./report.ts"

/** Runs the report that is open on each new connection, and stops it with its workspace. */
export const reportFeature: Feature = {
  open: (app) => followConnection(app.state, () => followReport(app)),
  close: ({ state }) => closeReport(state),
}
