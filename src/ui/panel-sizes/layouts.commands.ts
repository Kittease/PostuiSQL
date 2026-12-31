import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { layoutCommand } from "./layouts.ts"

/** After `:sidebar`. */
export const order = 12

/** `:layout`, from any panel. */
export function layoutsCommands(app: App): readonly Command[] {
  return [
    {
      name: "layout",
      argument: "[name]",
      description: "go to a layout, reset it, or show its line",
      run: (argument) => layoutCommand(app, argument),
    },
  ]
}
