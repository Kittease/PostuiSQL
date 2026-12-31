import type { Feature } from "../panel.ts"
import { followRoom, loadPanelSizes, savePanelSizes } from "./panel-sizes.ts"
import { dropUntrue } from "./say.ts"

/** Keeps the layout of the panels, and tells when the screen has no room for it. */
export const panelSizesFeature: Feature = {
  start: (app) => app.run(() => loadPanelSizes(app)),
  prepare: (screen, { state }) => dropUntrue(state, screen),
  draw: ({ frame }, app) => followRoom(app, frame.rect),
  stop: (app) => app.run(() => savePanelSizes(app)),
}
