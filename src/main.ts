import { commands } from "./cli/commands/index.ts"
import { usageError } from "./cli/errors.ts"
import { processIo } from "./cli/io.ts"
import { runCli } from "./cli/run.ts"
import { configLocations, systemEnvironment } from "./config/paths.ts"
import { loadSettings } from "./config/settings.ts"
import { createFakeServices } from "./core/fakes/index.ts"
import { type Services, systemClock } from "./core/index.ts"
import { createServices } from "./services.ts"
import { runUi } from "./ui/app.ts"
import { openSample } from "./ui/demo.ts"

const io = processIo()

/** Sample data in memory, on which time passes for real, with the settings of the user. */
function demoServices(projectDir: string | undefined): Services {
  const { connections, catalog, data, config, secrets, clipboard, files } = createFakeServices()
  config.loadedSettings = loadSettings(configLocations(systemEnvironment(), projectDir))
  return { connections, catalog, data, config, secrets, clipboard, clock: systemClock, files }
}

process.exitCode = await runCli(process.argv.slice(2), {
  io,
  commands,
  services: (projectDir) =>
    createServices({
      projectDir,
      warn: (message) => {
        void io.stderr.write(`warning: ${message}\n`)
      },
    }),
  openUi: async ({ target, demo, theme, projectDir, color }) => {
    if (demo) {
      await runUi(demoServices(projectDir), {
        color,
        theme: theme ?? "dark",
        note: (line) => io.stderr.write(`${line}\n`),
        open: openSample,
      })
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
