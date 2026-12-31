// The keys that resize the panels and hide the sidebar: those of vim for its windows, which every terminal sends.
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import {
  growPanel,
  resetPanelSizes,
  toggleSidebar,
  toggleSidebarAction,
  widenPanel,
} from "./panel-sizes.ts"

/** After the zoom, which is with the keys of the shell. */
export const order = 11

/** The actions that resize the panels and hide the sidebar. */
export function panelSizesActions(app: App): readonly Action[] {
  const { state } = app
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
    {
      id: toggleSidebarAction,
      description: "hide the sidebar, or show it again",
      // Only of use once it is hidden: nothing on the screen says then that there is one. What is
      // running needs the room of the pinned hints.
      hint: {
        label: "sidebar",
        pinned: true,
        when: () => state.panelSizes.sidebarHidden && !state.zoomed && state.busy.length === 0,
      },
      bindings: [{ context: "global", keys: "ctrl+w s" }],
      run: () => toggleSidebar(app),
    },
  ]
}
