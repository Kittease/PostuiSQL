import type { Command } from "../definition.ts"
import { guideDocument } from "../guide.ts"
import { textColumns } from "../rows.ts"

/** Last, after the list of commands. */
export const order = 1001

/** `postuisql agent-guide`: all that a script or an agent needs to know, in one text. */
const agentGuideCommand: Command = {
  name: "agent-guide",
  summary: "Print the guide for agents and scripts: every command, with examples",
  output: [{ name: "guide", description: "The text, in Markdown. A table prints it as it is" }],
  examples: [{ command: "postuisql agent-guide | head -n 1", stdout: "# PostuiSQL command line" }],
  run: async (context) => {
    const guide = guideDocument(context.commands)
    if (context.format === "table") {
      await context.print(guide)
      return
    }
    const rows = context.rows(textColumns("guide"))
    await rows.row([guide])
    await rows.end()
  },
}

/** The command of this file. */
export const agentGuideCommands: readonly Command[] = [agentGuideCommand]
