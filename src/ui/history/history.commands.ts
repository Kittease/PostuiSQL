// The command that opens the history.
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { openHistory } from "./history.ts"

/** `:history`, from any panel. */
export function historyCommands(app: App): readonly Command[] {
  return [
    {
      name: "history",
      description: "find a statement run before on this profile",
      run: () => openHistory(app),
    },
  ]
}
