// The command that lists the registers.
import { notify } from "../actions.ts"
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { type NamedText, showNamedTexts } from "./named-texts.ts"
import { registerNames } from "./registers.ts"
import type { Vim } from "./vim.ts"

function rowsOf(vim: Vim): NamedText[] {
  const rows: NamedText[] = []
  for (const name of registerNames) {
    const taken = vim.registerText(name)
    if (taken !== undefined) {
      const { text, mode } = taken
      rows.push({ name: `"${name}`, kind: mode === "line" ? "lines" : "text", text })
    }
  }
  return rows
}

/** Lists the registers that hold something. */
function showRegisters(app: App): void {
  const { vim } = app.state.editor
  const rows = rowsOf(vim)
  if (vim.message !== undefined) {
    // Why the clipboard is not in the list.
    notify(app.state, vim.message)
  }
  if (rows.length === 0) {
    notify(app.state, "Every register is empty.")
    return
  }
  showNamedTexts(app, "Registers", 'Type " and a name before y, d or p. Kept until you quit.', rows)
}

/** The command that lists the registers. */
export function registersCommands(app: App): readonly Command[] {
  return [
    {
      name: "registers",
      aliases: ["reg"],
      description: "show what was yanked and deleted",
      run: () => showRegisters(app),
    },
  ]
}
