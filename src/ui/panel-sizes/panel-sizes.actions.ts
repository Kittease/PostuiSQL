// The keys that resize the panels, place them and hide the sidebar: those of vim for its windows, which every terminal sends.
import type { MainArrangement } from "../../core/index.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import {
  growPanel,
  placePanel,
  resetPanelSizes,
  toggleSidebar,
  toggleSidebarAction,
  widenPanel,
} from "./panel-sizes.ts"

/** After the zoom, which is with the keys of the shell. */
export const order = 11

function placeAction(
  app: App,
  name: string,
  key: string,
  where: string,
  arrangement: MainArrangement,
  first: boolean,
): Action {
  return {
    id: `panel.place-${name}`,
    description: `put SQL or Results ${where} the other`,
    bindings: [{ context: "global", keys: `ctrl+w ${key}` }],
    run: () => placePanel(app, arrangement, first),
  }
}

/** The actions that resize the panels, place them and hide the sidebar. */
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
    placeAction(app, "left", "H", "on the left of", "side-by-side", true),
    placeAction(app, "right", "L", "on the right of", "side-by-side", false),
    placeAction(app, "above", "K", "above", "stacked", true),
    placeAction(app, "below", "J", "below", "stacked", false),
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
