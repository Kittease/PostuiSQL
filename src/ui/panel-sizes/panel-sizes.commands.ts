import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { toggleSidebar } from "./panel-sizes.ts"

/** After those of the shell. */
export const order = 11

/** `:sidebar`, from any panel. */
export function panelSizesCommands(app: App): readonly Command[] {
  return [
    {
      name: "sidebar",
      description: "hide or show the panels on the left",
      run: () => toggleSidebar(app),
    },
  ]
}
