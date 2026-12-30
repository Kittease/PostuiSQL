// The command that shows the plan of a statement.
import { notify } from "../actions.ts"
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { explainStatement } from "./explain.ts"

/** After `:run`. */
export const order = 25

/** `:explain` and `:explain analyze`, from any panel. */
export function explainCommands(app: App): readonly Command[] {
  return [
    {
      name: "explain",
      argument: "[analyze]",
      description: "show the plan of the statement, or run it, measure it and undo it",
      run: (argument) => {
        const word = argument.toLowerCase()
        if (word === "" || word === "analyze" || word === "analyse") {
          explainStatement(app, word !== "")
        } else {
          const message = `:explain does not know "${argument}". Type :explain or :explain analyze.`
          notify(app.state, message, "error")
        }
      },
    },
  ]
}
