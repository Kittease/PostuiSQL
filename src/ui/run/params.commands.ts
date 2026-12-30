// The command that asks for the parameters again.
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { runWithParameters } from "./run.ts"

/** After `:run`. */
export const order = 21

/** `:params`, from any panel. */
export function paramsCommands(app: App): readonly Command[] {
  return [
    {
      name: "params",
      description: "change the values of the :name parameters, then run again",
      run: () => runWithParameters(app),
    },
  ]
}
