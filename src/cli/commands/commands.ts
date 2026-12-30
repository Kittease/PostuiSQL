import type { Command } from "../definition.ts"
import { usage } from "../help.ts"
import { textColumns } from "../rows.ts"

/** `postuisql commands`: lets a script or an agent discover the others. */
export const commandsCommand: Command = {
  name: "commands",
  summary: "List every command",
  output: [
    { name: "command", description: "The words that call the command" },
    { name: "usage", description: "The command line, with its arguments and its own flags" },
    { name: "summary", description: "What the command does" },
  ],
  examples: ["postuisql commands --format json"],
  run: async (context) => {
    const rows = context.rows(textColumns("command", "usage", "summary"))
    for (const command of context.commands) {
      await rows.row([command.name, usage(command), command.summary])
    }
    await rows.end()
  },
}
