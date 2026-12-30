import type { Command } from "../definition.ts"
import { commandsCommand } from "./commands.ts"
import { profilesListCommand, profilesShowCommand } from "./profiles.ts"

/** Every command, in the order of the help. A new command adds its import and its line here. */
export const commands: readonly Command[] = [
  profilesListCommand,
  profilesShowCommand,
  commandsCommand,
]
