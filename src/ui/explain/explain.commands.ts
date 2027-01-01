// The command that shows the plan of a statement.
import { notify } from "../actions.ts"
import type { Command } from "../command-line/registry.ts"
import { engineOfSession } from "../engine.ts"
import type { App } from "../panel.ts"
import { explainStatement } from "./explain.ts"
import { canMeasure } from "./measuring.ts"

/** After `:run`. */
export const order = 25

/** `:explain` and `:explain analyze`, from any panel. */
export function explainCommands(app: App): readonly Command[] {
  const isMeasured = () => canMeasure(engineOfSession(app.state.session))
  return [
    {
      name: "explain",
      argument: "[analyze]",
      description: "show the plan of the statement, or run it, measure it and undo it",
      offered: () =>
        isMeasured() ? null : { argument: null, description: "show the plan of the statement" },
      run: (argument) => {
        const word = argument.toLowerCase()
        if (word === "" || word === "analyze" || word === "analyse") {
          explainStatement(app, word !== "")
        } else {
          const known = isMeasured() ? ":explain or :explain analyze" : ":explain alone"
          const message = `:explain does not know "${argument}". Type ${known}.`
          notify(app.state, message, "error")
        }
      },
    },
  ]
}
