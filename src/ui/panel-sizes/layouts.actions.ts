import { layoutGroup } from "../help.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { nextLayout } from "./layouts.ts"

/** After the keys that change the layout. */
export const order = 12

/** The key that goes through the named layouts. */
export function layoutsActions(app: App): readonly Action[] {
  return [
    {
      id: "panel.next-layout",
      description: "go to the next layout of config.toml",
      group: layoutGroup,
      bindings: [{ context: "global", keys: "ctrl+w space" }],
      run: ({ count }) => nextLayout(app, count),
    },
  ]
}
