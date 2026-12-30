import { commands } from "./cli/commands/index.ts"
import { usageError } from "./cli/errors.ts"
import { processIo } from "./cli/io.ts"
import { runCli } from "./cli/run.ts"

const io = processIo()

process.exitCode = await runCli(process.argv.slice(2), {
  io,
  commands,
  openUi: async ({ target }) => {
    if (target !== undefined) {
      throw usageError(
        `"${target}" is not a command, and PostuiSQL cannot open profiles yet. Run postuisql --help to list the commands.`,
      )
    }
    await io.stdout.write(
      "PostuiSQL has no interface yet. Run it with --help to list its commands.\n",
    )
  },
})
