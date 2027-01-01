// Makes `node:sqlite` ignore `limits`, as Node does before 24.15. Loaded before a program, with
// `--import`: this module then takes the place of `node:sqlite` in all the others.
import { registerHooks } from "node:module"
import { DatabaseSync as CurrentDatabaseSync, type DatabaseSyncOptions } from "node:sqlite"

/** The class of `node:sqlite`, without the limits. */
export class DatabaseSync extends CurrentDatabaseSync {
  constructor(path: string | Buffer | URL, options: DatabaseSyncOptions = {}) {
    const { limits: _ignored, ...known } = options
    super(path, known)
  }
}

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "node:sqlite"
      ? { url: import.meta.url, format: "module-typescript", shortCircuit: true }
      : next(specifier, context),
})
