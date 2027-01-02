// Opens connections for the rest of the program, with what the `PG*` variables add to a profile.
import { type ConnectionService, serverTarget } from "../core/index.ts"
import { currentSystem, resolveParams, type System } from "./params.ts"
import { openConnection } from "./reconnect.ts"

/**
 * Creates the service that connects to real servers.
 *
 * The target decides where to connect and as whom. `PGSSLROOTCERT` applies when the target names
 * no authorities, `PGCHANNELBINDING` when it does not choose, and `PGCONNECT_TIMEOUT`, `PGAPPNAME`
 * and `PGOPTIONS` when the options of the call do not say. A variable that cannot be used rejects the
 * connection with a sentence that names it.
 */
export function createConnectionService(system: System = currentSystem()): ConnectionService {
  return {
    connect: async (target, password, options = {}) => {
      const { host, port, database, user, sslMode, sslRootCert, readOnly } = target
      const { applicationName, serverOptions } = options
      const params = resolveParams(
        {
          explicit: {
            host,
            port,
            database,
            user,
            sslMode,
            sslRootCert,
            readOnly,
            channelBinding: target.channelBinding,
            applicationName,
            options: serverOptions,
          },
        },
        system,
      )
      const { connectTimeout } = params
      const fromEnvironment = connectTimeout === undefined ? undefined : connectTimeout * 1000
      return openConnection(
        serverTarget(
          {
            host: params.host,
            port: params.port,
            database: params.database,
            user: params.user,
            sslMode: params.sslMode,
            sslRootCert: params.sslRootCert,
            readOnly: params.readOnly,
          },
          null,
          false,
          params.channelBinding ?? null,
          target.ssh ?? null,
        ),
        password,
        {
          signal: options.signal,
          timeoutMs: options.timeoutMs ?? fromEnvironment,
          applicationName: params.applicationName,
          serverOptions: params.options,
          route: options.route,
        },
      )
    },
  }
}
