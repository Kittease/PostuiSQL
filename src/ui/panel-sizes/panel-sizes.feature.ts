import type { Feature } from "../panel.ts"
import { loadPanelSizes, savePanelSizes } from "./panel-sizes.ts"

/** Keeps the sizes of the panels from one time to the next. */
export const panelSizesFeature: Feature = {
  start: (app) => app.run(() => loadPanelSizes(app)),
  stop: (app) => app.run(() => savePanelSizes(app)),
}
