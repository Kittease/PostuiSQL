import { commands } from "./cli/commands/index.ts"
import { usageError } from "./cli/errors.ts"
import { processIo } from "./cli/io.ts"
import { runCli } from "./cli/run.ts"
import { createExternalEditor } from "./config/external-editor.ts"
import { configLocations, systemEnvironment } from "./config/paths.ts"
import { loadSettings } from "./config/settings.ts"
import { createFakeServices } from "./core/fakes/index.ts"
import { type Services, systemClock } from "./core/index.ts"
import { createServices, interfaceServices, type RealServices } from "./services.ts"
import { notify } from "./ui/actions.ts"
import { runUi } from "./ui/app.ts"
import { openSample } from "./ui/demo.ts"

const io = processIo()

/**
 * Sample data in memory, on which time passes for real, with the settings and the text editor of
 * the user.
 */
function demoServices(projectDir: string | undefined): Services {
  const { connections, catalog, data, config, secrets, clipboard, files } = createFakeServices()
  config.loadedSettings = loadSettings(configLocations(systemEnvironment(), projectDir))
  const clock = systemClock
  const externalEditor = createExternalEditor({ platform: process.platform, env: process.env })
  return { connections, catalog, data, config, secrets, clipboard, externalEditor, clock, files }
}

/** The real services. A project directory that cannot be used is a mistake in the command line. */
function realServices(
  projectDir: string | undefined,
  warn: (message: string) => void,
): RealServices {
  try {
    return createServices({ projectDir, warn })
  } catch (error) {
    throw usageError(error instanceof Error ? error.message : String(error))
  }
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
    // A line on stderr would be written over the interface: a warning becomes a message in it.
    let warn = (_message: string) => {}
    const services = interfaceServices(realServices(projectDir, (message) => warn(message)))
    await runUi(services, {
      color,
      theme: theme ?? "dark",
      note: (line) => io.stderr.write(`${line}\n`),
      open: async ({ state, redraw }) => {
        warn = (message) => {
          notify(state, message, "warning")
          redraw()
        }
      },
    })
  },
})
