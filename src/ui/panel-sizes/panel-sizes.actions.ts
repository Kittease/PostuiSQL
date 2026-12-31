// The keys that resize the panels: those of vim for its windows, which every terminal sends.
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { growPanel, resetPanelSizes, widenPanel } from "./panel-sizes.ts"

/** After the zoom, which is with the keys of the shell. */
export const order = 11

/** The actions that resize the panels. */
export function panelSizesActions(app: App): readonly Action[] {
  return [
    {
      id: "panel.grow",
      description: "make the panel larger",
      bindings: [{ context: "global", keys: "ctrl+w +" }],
      run: ({ count }) => growPanel(app, count),
    },
    {
      id: "panel.shrink",
      description: "make the panel smaller",
      bindings: [{ context: "global", keys: "ctrl+w -" }],
      run: ({ count }) => growPanel(app, -count),
    },
    {
      id: "panel.widen",
      description: "make the panel wider",
      bindings: [{ context: "global", keys: "ctrl+w >" }],
      run: ({ count }) => widenPanel(app, count),
    },
    {
      id: "panel.narrow",
      description: "make the panel narrower",
      bindings: [{ context: "global", keys: "ctrl+w <" }],
      run: ({ count }) => widenPanel(app, -count),
    },
    {
      id: "panel.reset-sizes",
      description: "reset the sizes of the panels",
      bindings: [{ context: "global", keys: "ctrl+w =" }],
      run: () => resetPanelSizes(app),
    },
  ]
}
