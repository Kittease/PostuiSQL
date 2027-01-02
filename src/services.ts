// The real services: what the interfaces of `src/core` stand for outside tests and the demo.
import { dirname } from "node:path"
import { createClipboard } from "./config/clipboard.ts"
import { createExternalEditor } from "./config/external-editor.ts"
import { createFileService } from "./config/file-service.ts"
import { configLocations, systemEnvironment } from "./config/paths.ts"
import { createSecretStore } from "./config/secrets.ts"
import { createConfigService } from "./config/service.ts"
import { type Clipboard, type Services, systemClock } from "./core/index.ts"
import { createServerServices } from "./engines/drivers.ts"
import { engines, engineWithId } from "./engines/index.ts"
import { driverFactories } from "./generated/drivers.ts"
import { createTunnelOpener } from "./ssh/opener.ts"

/** Settings of `createServices`. */
export interface ServicesOptions {
  /** The value of `--project-dir`. Without it, the repository is found from the working directory. */
  readonly projectDir: string | undefined
  /** Receives what the user should know and that is not an error, as a sentence. */
  readonly warn: (message: string) => void
}

/** The clipboard of this computer, or of the terminal when the program runs in one. */
export function createSystemClipboard(): Clipboard {
  // The stream the interface draws on, so that a sequence never lands inside a frame.
  const terminal = process.stdout.isTTY
    ? (sequence: string) => {
        process.stdout.write(sequence)
      }
    : null
  return createClipboard({ platform: process.platform, env: process.env, terminal })
}

/**
 * Creates the services that work on a real server, on the files of the user and on their system.
 * Nothing is read from the files, the keychain or a server yet. Throws when the project directory
 * does not exist.
 */
export function createServices({ projectDir, warn }: ServicesOptions): Services {
  const environment = systemEnvironment()
  const locations = configLocations(environment, projectDir)
  const { connections, catalog, data, backups, findPassword } = createServerServices(
    driverFactories.map((create) => create({ warn })),
    createTunnelOpener(),
  )
  return {
    config: createConfigService(locations, engines),
    secrets: createSecretStore({
      repository: locations.repo === undefined ? null : dirname(locations.repo),
      findPassword,
      passwordElsewhere: (engine) => engineWithId(engine).profile.passwordElsewhere,
    }),
    connections,
    catalog,
    data,
    backups,
    clipboard: createSystemClipboard(),
    externalEditor: createExternalEditor({ platform: process.platform, env: process.env }),
    clock: systemClock,
    files: createFileService(environment),
  }
}
