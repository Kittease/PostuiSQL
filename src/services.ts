// The real services: what the interfaces of `src/core` stand for outside tests and the demo.
import { dirname } from "node:path"
import { createExternalEditor } from "./config/external-editor.ts"
import { configLocations, systemEnvironment } from "./config/paths.ts"
import { createSecretStore } from "./config/secrets.ts"
import { createConfigService } from "./config/service.ts"
import { createTextFiles } from "./config/text-files.ts"
import { type ConnectionTarget, type Services, systemClock, type TextFiles } from "./core/index.ts"
import { createCatalogService } from "./db/catalog.ts"
import { createDataService } from "./db/data.ts"
import { readPgpass } from "./pg/pgpass.ts"
import { createConnectionService } from "./pg/service.ts"

/** The services that work on a real server and on the files of the user, so far. */
export type RealServices = Pick<
  Services,
  "config" | "secrets" | "connections" | "catalog" | "data" | "externalEditor" | "clock"
> & { readonly files: TextFiles }

/** Settings of `createServices`. */
export interface ServicesOptions {
  /** The value of `--project-dir`. Without it, the repository is found from the working directory. */
  readonly projectDir: string | undefined
  /** Receives what the user should know and that is not an error, as a sentence. */
  readonly warn: (message: string) => void
}

/**
 * Creates the services. Nothing is read from the files, the keychain or a server yet. Throws when
 * the project directory does not exist.
 */
export function createServices({ projectDir, warn }: ServicesOptions): RealServices {
  const locations = configLocations(systemEnvironment(), projectDir)
  async function pgpass(target: ConnectionTarget): Promise<string | null> {
    const { host, port, database, user } = target
    const { password, warning } = readPgpass({ host, port, database, user })
    if (warning !== undefined) {
      warn(warning)
    }
    return password === undefined ? null : password.reveal()
  }
  const catalog = createCatalogService()
  return {
    config: createConfigService(locations),
    secrets: createSecretStore({
      repository: locations.repo === undefined ? null : dirname(locations.repo),
      pgpass,
    }),
    connections: createConnectionService(),
    catalog,
    data: createDataService(catalog),
    externalEditor: createExternalEditor({ platform: process.platform, env: process.env }),
    clock: systemClock,
    files: createTextFiles(),
  }
}

function notYet(what: string): Promise<never> {
  return Promise.reject(new Error(`PostuiSQL cannot ${what} yet.`))
}

/**
 * Completes the services with what the interface expects. Those that have no implementation yet
 * reject with a sentence for the user.
 */
export function interfaceServices(services: RealServices): Services {
  const { config, secrets, connections, catalog, externalEditor, clock, files } = services
  return {
    connections,
    catalog,
    data: {
      open: () => notYet("read rows from a server"),
      apply: () => notYet("write to a server"),
    },
    config,
    secrets,
    clipboard: { write: () => notYet("write to the clipboard of the system") },
    externalEditor,
    clock,
    files: {
      readText: (path) => files.readText(path),
      writeText: () => notYet("write files"),
      appendText: () => notYet("write files"),
      list: () => notYet("list files"),
      remove: () => notYet("delete files"),
    },
  }
}
