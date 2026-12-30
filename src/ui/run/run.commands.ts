// The command that runs the SQL panel.
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { runBuffer } from "./run.ts"

/** After the commands of the shell, before `:format`. */
export const order = 20

/** `:run`, from any panel. */
export function runCommands(app: App): readonly Command[] {
  return [
    {
      name: "run",
      description: "run every statement of the SQL text",
      run: () => runBuffer(app),
    },
  ]
}
