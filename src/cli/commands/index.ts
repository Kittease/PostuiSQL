import type { Command } from "../definition.ts"
import { commandsCommand } from "./commands.ts"
import { profilesListCommand, profilesShowCommand } from "./profiles.ts"
import { schemaListCommand, schemaShowCommand } from "./schema.ts"

/** Every command, in the order of the help. A new command adds its import and its line here. */
export const commands: readonly Command[] = [
  profilesListCommand,
  profilesShowCommand,
  schemaListCommand,
  schemaShowCommand,
  commandsCommand,
]
