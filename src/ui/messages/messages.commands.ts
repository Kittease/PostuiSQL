import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { openMessages } from "./messages.ts"

/** The command that shows the last messages. */
export function messagesCommands({ state }: App): readonly Command[] {
  return [
    {
      name: "messages",
      aliases: ["mes"],
      description: "show the last messages in full",
      run: () => openMessages(state),
    },
  ]
}
