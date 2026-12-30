import { commands } from "./cli/commands/index.ts"
import { usageError } from "./cli/errors.ts"
import { processIo } from "./cli/io.ts"
import { runCli } from "./cli/run.ts"
import { createFakeServices } from "./core/fakes/index.ts"
import { runUi } from "./ui/app.ts"

const io = processIo()

process.exitCode = await runCli(process.argv.slice(2), {
  io,
  commands,
  openUi: async ({ target, demo, theme, color }) => {
    if (demo) {
      await runUi(createFakeServices(), { color, theme: theme ?? "dark" })
      return
    }
    if (target !== undefined) {
      throw usageError(
        `"${target}" is not a command, and PostuiSQL cannot open profiles yet. Run postuisql --help to list the commands.`,
      )
    }
    await io.stdout.write(
      "PostuiSQL cannot connect to a server yet. Run postuisql --demo to see the interface on sample data.\n",
    )
  },
})
