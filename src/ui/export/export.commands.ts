// The command that saves rows in a file.
import { notify } from "../actions.ts"
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { exportFormats, startExport } from "./export.ts"

/** After `:copy`. */
export const order = 41

/** `:export`, for the selected rows or every row of the statement. */
export function exportCommands(app: App): readonly Command[] {
  const names = exportFormats.join(", ")
  return [
    {
      name: "export",
      argument: "<fmt> [path]",
      description: `save rows in a file as ${names}`,
      run: (argument) => {
        const [, name = "", path = ""] = /^(\S+)\s*(.*)$/s.exec(argument) ?? []
        const format = exportFormats.find((one) => one === name.toLowerCase())
        if (format === undefined) {
          notify(app.state, `There is no format "${name}". Choose one of: ${names}.`, "error")
        } else {
          startExport(app, format, path)
        }
      },
    },
  ]
}
