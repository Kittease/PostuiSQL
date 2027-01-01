// The services that talk to a server: each call goes to the driver of the engine of its connection.
import {
  type CatalogService,
  ConnectionError,
  type ConnectionService,
  type ConnectionTarget,
  type DataService,
  type EngineDriver,
  type FoundPassword,
  findDriver,
} from "../core/index.ts"

/** The part of `Services` that talks to a server. */
export interface ServerServices {
  readonly connections: ConnectionService
  readonly catalog: CatalogService
  readonly data: DataService
  /** `EngineDriver.findPassword` of the engine of the target, and of no other. */
  readonly findPassword: (target: ConnectionTarget) => Promise<FoundPassword | null>
}

/**
 * Creates the services of several engines from their drivers. A call for an engine that has no
 * driver rejects with a `RefusedError` that names it, and reaches no server.
 */
export function createServerServices(drivers: readonly EngineDriver[]): ServerServices {
  const driverOf = (target: ConnectionTarget) => findDriver(drivers, target)
  return {
    connections: {
      connect: async (target, password, options) => {
        const { connections } = driverOf(target)
        // Without its tunnel, the password would go to another server that has this name or address here.
        if (target.ssh !== undefined) {
          throw new ConnectionError(
            "unreachable",
            `This version of PostuiSQL cannot open the SSH tunnel through ${target.ssh} that the profile asks for. Open one with ssh -L, and give its local port to a profile without ssh.`,
          )
        }
        return connections.connect(target, password, options)
      },
    },
    catalog: {
      databases: async (connection) => driverOf(connection.target).catalog.databases(connection),
      snapshot: async (connection) => driverOf(connection.target).catalog.snapshot(connection),
      refresh: async (connection) => driverOf(connection.target).catalog.refresh(connection),
      detail: async (connection, relation) =>
        driverOf(connection.target).catalog.detail(connection, relation),
      ddl: async (connection, relation) =>
        driverOf(connection.target).catalog.ddl(connection, relation),
    },
    data: {
      open: async (connection, sql, params, options) =>
        driverOf(connection.target).data.open(connection, sql, params, options),
      apply: async (connection, changes, options) =>
        driverOf(connection.target).data.apply(connection, changes, options),
      importRows: async (connection, rows, options) =>
        driverOf(connection.target).data.importRows(connection, rows, options),
      changeStructure: async (connection, plan, options) =>
        driverOf(connection.target).data.changeStructure(connection, plan, options),
    },
    findPassword: async (target) => driverOf(target).findPassword(target),
  }
}
