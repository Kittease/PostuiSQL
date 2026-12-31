import type { Feature } from "../panel.ts"
import { followRoom, loadPanelSizes, savePanelSizes } from "./panel-sizes.ts"

/** Keeps the sizes and the places of the panels, and tells when the screen has no room for them. */
export const panelSizesFeature: Feature = {
  start: (app) => app.run(() => loadPanelSizes(app)),
  draw: ({ rect }, app) => followRoom(app, rect.columns),
  stop: (app) => app.run(() => savePanelSizes(app)),
}
