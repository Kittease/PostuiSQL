// The keys that resize the panels, move them and hide them: those of vim for its windows, which every terminal sends.
import type { PanelSide } from "../../core/index.ts"
import { layoutGroup } from "../help.ts"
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
    description: `put the panel ${where}`,
    group: layoutGroup,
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
      description: "make the panel taller, or else wider",
      group: layoutGroup,
      bindings: [{ context: "global", keys: "ctrl+w +" }],
      run: ({ count }) => growPanel(app, count),
    },
    {
      id: "panel.shrink",
      description: "make the panel shorter, or else narrower",
      group: layoutGroup,
      bindings: [{ context: "global", keys: "ctrl+w -" }],
      run: ({ count }) => growPanel(app, -count),
    },
    {
      id: "panel.widen",
      description: "make the panel wider",
      group: layoutGroup,
      bindings: [{ context: "global", keys: "ctrl+w >" }],
      run: ({ count }) => widenPanel(app, count),
    },
    {
      id: "panel.narrow",
      description: "make the panel narrower",
      group: layoutGroup,
      bindings: [{ context: "global", keys: "ctrl+w <" }],
      run: ({ count }) => widenPanel(app, -count),
    },
    {
      id: "panel.reset-sizes",
      description: "make the size of every panel automatic",
      group: layoutGroup,
      bindings: [{ context: "global", keys: "ctrl+w =" }],
      run: () => resetPanelSizes(app),
    },
    placeAction(app, "left", "H", "far left, or left of panel N"),
    placeAction(app, "right", "L", "far right, or right of panel N"),
    placeAction(app, "above", "K", "at the top, or above panel N"),
    placeAction(app, "below", "J", "at the bottom, or below panel N"),
    {
      id: "panel.exchange",
      description: "exchange the panel with the next, or panel N",
      group: layoutGroup,
      bindings: [{ context: "global", keys: "ctrl+w x" }],
      run: (invocation) => exchangePanel(app, invocation),
    },
    {
      id: "panel.rotate",
      description: "rotate the row or column of the panel",
      group: layoutGroup,
      bindings: [{ context: "global", keys: "ctrl+w r" }],
      run: ({ count }) => rotatePanels(app, count),
    },
    {
      id: "panel.rotate-back",
      description: "rotate the row or column of the panel back",
      group: layoutGroup,
      bindings: [{ context: "global", keys: "ctrl+w R" }],
      run: ({ count }) => rotatePanels(app, -count),
    },
    {
      id: "panel.hide",
      description: "hide the panel, until you go to it",
      group: layoutGroup,
      bindings: [{ context: "global", keys: "ctrl+w c" }],
      run: () => hideFocusedPanel(app),
    },
    {
      id: toggleSidebarAction,
      description: "hide panels 1 to 4, or show them again",
      group: layoutGroup,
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
