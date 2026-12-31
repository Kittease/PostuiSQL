import type { Feature } from "../panel.ts"
import { followRoom, loadPanelSizes, savePanelSizes } from "./panel-sizes.ts"

/** Keeps the layout of the panels, and tells when the screen has no room for it. */
export const panelSizesFeature: Feature = {
  start: (app) => app.run(() => loadPanelSizes(app)),
  draw: ({ frame }, app) => followRoom(app, frame.rect),
  stop: (app) => app.run(() => savePanelSizes(app)),
}
