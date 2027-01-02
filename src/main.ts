import { commands } from "./cli/commands/index.ts"
import { usageError } from "./cli/errors.ts"
import { processIo } from "./cli/io.ts"
import { runCli } from "./cli/run.ts"
import { systemEnvFiles } from "./config/database-url.ts"
import { createExternalEditor } from "./config/external-editor.ts"
import { createFileService } from "./config/file-service.ts"
import { configLocations, systemEnvironment } from "./config/paths.ts"
import { loadSettings } from "./config/settings.ts"
import { createFakeServices } from "./core/fakes/index.ts"
import { type Services, systemClock, visibleLines } from "./core/index.ts"
import { offerOf, startOf } from "./launch.ts"
import { createServices, createSystemClipboard } from "./services.ts"
import { notify } from "./ui/actions.ts"
import { runUi } from "./ui/app.ts"
import { colorDepth } from "./ui/color-depth.ts"
import { openSample } from "./ui/demo.ts"
import { takeOffer } from "./ui/profiles/temporary.ts"
import { openStart } from "./ui/start.ts"

const io = processIo()

/**
 * Sample data in memory, on which time passes for real, with the settings, the text editor and the
 * clipboard of the user.
 */
function demoServices(projectDir: string | undefined): Services {
  const { connections, catalog, data, backups, config, secrets, files } = createFakeServices()
  const environment = systemEnvironment()
  config.loadedSettings = loadSettings(configLocations(environment, projectDir))
  const disk = createFileService(environment)
  const clock = systemClock
  const clipboard = createSystemClipboard()
  const externalEditor = createExternalEditor({ platform: process.platform, env: process.env })
  return {
    connections,
    catalog,
    data,
    backups,
    config,
    secrets,
    clipboard,
    externalEditor,
    clock,
    files: {
      // What the user names is on the disk, so that `:import` and `:export` can be tried. The state of
      // the app is not.
      readText: (path) => disk.readText(path),
      openReader: (path) => disk.openReader(path),
      openWriter: (path, options) => disk.openWriter(path, options),
      kindOf: (path) => disk.kindOf(path),
      writeText: (path, text) => files.writeText(path, text),
      appendText: (path, text) => files.appendText(path, text),
      changeText: (path, change) => files.changeText(path, change),
      list: (path) => files.list(path),
      remove: (path) => files.remove(path),
    },
  }
}

/** The real services. A project directory that cannot be used is a mistake in the command line. */
function realServices(projectDir: string | undefined, warn: (message: string) => void): Services {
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
    const colors = colorDepth(process.env, process.platform, color)
    if (demo) {
      await runUi(demoServices(projectDir), {
        colors,
        theme,
        note: (line) => io.stderr.write(`${line}\n`),
        open: openSample,
      })
      return
    }
    // A line on stderr would be written over the interface: a warning becomes a message in it.
    let warn = (_message: string) => {}
    const services = realServices(projectDir, (message) => warn(message))
    // Before the interface opens: a name that does not exist is a mistake in the command line.
    const start =
      target === undefined
        ? null
        : await startOf(target, services.config, (line) =>
            io.stderr.write(`${visibleLines(line)}\n`),
          )
    const offer =
      target === undefined ? await offerOf(systemEnvironment(), systemEnvFiles(), projectDir) : null
    await runUi(services, {
      colors,
      theme,
      note: (line) => io.stderr.write(`${line}\n`),
      open: async (app) => {
        warn = (message) => {
          notify(app.state, message, "warning")
          app.redraw()
        }
        if (offer !== null) {
          takeOffer(app, offer)
        }
        if (start !== null) {
          await openStart(app, start)
        }
      },
    })
  },
})
