// The keys that resize the panels, move them and hide them: those of vim for its windows, which every terminal sends.
import type { PanelSide } from "../../core/index.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { isSidebarHidden } from "./arrangement.ts"
import { exchangePanel, movePanelTo, rotatePanels } from "./move-panel.ts"
import {
  growPanel,
  hideFocusedPanel,
  resetPanelSizes,
  toggleSidebar,
  toggleSidebarAction,
  widenPanel,
} from "./panel-sizes.ts"

/** After the zoom, which is with the keys of the shell. */
export const order = 11

function placeAction(app: App, side: PanelSide, key: string, where: string): Action {
  return {
    id: `panel.place-${side}`,
    description: `put the panel ${where} another`,
    bindings: [{ context: "global", keys: `ctrl+w ${key}` }],
    run: (invocation) => movePanelTo(app, side, invocation),
  }
}

/** The actions that resize the panels, move them and hide them. */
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
    placeAction(app, "left", "H", "far left, or left of"),
    placeAction(app, "right", "L", "far right, or right of"),
    placeAction(app, "above", "K", "at the top, or above"),
    placeAction(app, "below", "J", "at the bottom, or below"),
    {
      id: "panel.exchange",
      description: "exchange the panel with the next, or a number",
      bindings: [{ context: "global", keys: "ctrl+w x" }],
      run: (invocation) => exchangePanel(app, invocation),
    },
    {
      id: "panel.rotate",
      description: "rotate the panels of the row or column",
      bindings: [{ context: "global", keys: "ctrl+w r" }],
      run: ({ count }) => rotatePanels(app, count),
    },
    {
      id: "panel.rotate-back",
      description: "rotate the panels of the row or column back",
      bindings: [{ context: "global", keys: "ctrl+w R" }],
      run: ({ count }) => rotatePanels(app, -count),
    },
    {
      id: "panel.hide",
      description: "hide the panel",
      bindings: [{ context: "global", keys: "ctrl+w c" }],
      run: () => hideFocusedPanel(app),
    },
    {
      id: toggleSidebarAction,
      description: "hide the sidebar, or show it again",
      // Only of use once it is hidden: nothing on the screen says then that there is one. What is
      // running needs the room of the pinned hints.
      hint: {
        label: "sidebar",
        pinned: true,
        when: () => isSidebarHidden(state) && !state.zoomed && state.busy.length === 0,
      },
      bindings: [{ context: "global", keys: "ctrl+w s" }],
      run: () => toggleSidebar(app),
    },
  ]
}
