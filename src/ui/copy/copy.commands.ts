// The command that copies rows in the format of the user.
import { notify } from "../actions.ts"
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { copyFormats, copyRows } from "./copy.ts"

/** After the commands of the editor. */
export const order = 40

/** `:copy`, for the selected rows or the one of the cursor. */
export function copyCommands(app: App): readonly Command[] {
  const names = copyFormats.join(", ")
  return [
    {
      name: "copy",
      argument: "<format>",
      description: `copy rows as ${names}`,
      run: (argument) => {
        const format = copyFormats.find((name) => name === argument.toLowerCase())
        if (format === undefined) {
          notify(app.state, `There is no format "${argument}". Choose one of: ${names}.`, "error")
        } else {
          copyRows(app, format)
        }
      },
    },
  ]
}
