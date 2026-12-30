// The key that runs the SQL panel.
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { runAtCursor } from "./run.ts"

/** Before the other keys of the editor, so that its hint is the first one. */
export const order = 25

/** Running the statement under the cursor, or what is selected. */
export function runActions(app: App): readonly Action[] {
  return [
    {
      id: "editor.run",
      description: "run the statement, or the selection",
      hint: { label: "run" },
      bindings: [{ context: "component:editor", keys: "enter", modes: ["normal", "visual"] }],
      run: () => runAtCursor(app),
    },
  ]
}
