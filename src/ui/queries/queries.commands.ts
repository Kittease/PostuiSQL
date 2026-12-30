// The command that saves the text of the SQL panel under a name. `:w` is in the review.
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { saveAs } from "./save.ts"

/** After those of the buffers. */
export const order = 41

/** `:saveas`, from any panel. */
export function queriesCommands(app: App): readonly Command[] {
  return [
    {
      name: "saveas",
      argument: "<name>",
      description: "save the SQL as a snippet, in the scope you choose",
      run: (name) => app.run(() => saveAs(app, name)),
    },
  ]
}
