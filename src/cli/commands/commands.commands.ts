import type { Command } from "../definition.ts"
import { usage } from "../help.ts"
import { textColumns } from "../rows.ts"

/** After the commands it helps to find. */
export const order = 1000

/** `postuisql commands`: lets a script or an agent discover the others. */
const commandsCommand: Command = {
  name: "commands",
  summary: "List every command",
  output: [
    { name: "command", description: "The words that call the command" },
    { name: "usage", description: "The command line, with its arguments and its own flags" },
    { name: "summary", description: "What the command does" },
  ],
  examples: [
    {
      command: "postuisql commands --format csv | head -n 2",
      stdout: `command,usage,summary
profiles list,postuisql profiles list,List the saved profiles`,
    },
  ],
  run: async (context) => {
    const rows = context.rows(textColumns("command", "usage", "summary"))
    for (const command of context.commands) {
      await rows.row([command.name, usage(command), command.summary])
    }
    await rows.end()
  },
}

/** The commands about the commands. */
export const commandsCommands: readonly Command[] = [commandsCommand]
