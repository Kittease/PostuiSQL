// The command that formats the text of the SQL panel.
import { notify } from "../actions.ts"
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"

/** After the commands of the shell. */
export const order = 30

/** `:format`, which does what `gg=G` does, from any panel. */
export function formatCommands(app: App): readonly Command[] {
  const { state } = app
  return [
    {
      name: "format",
      description: "format the whole SQL text",
      run: () => {
        const { vim } = state.editor
        const before = vim.buffer.text
        vim.formatAll()
        if (vim.buffer.text === before) {
          notify(state, "The SQL text is already formatted.")
        }
      },
    },
  ]
}
