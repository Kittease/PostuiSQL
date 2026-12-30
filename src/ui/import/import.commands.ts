import { notify } from "../actions.ts"
import { mayEdit } from "../capability.ts"
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { importCsv } from "./import.ts"

/** The command that imports a file into the open table. */
export function importCommands(app: App): readonly Command[] {
  const { state } = app
  return [
    {
      name: "import",
      argument: "<path>",
      description: "add the rows of a CSV file to the open table",
      run: (path) => {
        if (!mayEdit(state)) {
          return
        }
        const { open } = state
        const { connection } = state.session
        if (connection === null || open?.kind !== "table") {
          notify(state, "Open the table to import into, then type :import again.", "error")
          return
        }
        const { schema, name } = open.relation
        app.run(() => importCsv(app, connection, { schema, name }, path))
      },
    },
  ]
}
