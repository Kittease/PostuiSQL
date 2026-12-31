import {
  type Connection,
  type ConnectionTarget,
  defaultEngineId,
  type Engine,
  findEngine,
  type TypeRegistry,
} from "../core/index.ts"
import { engines } from "../generated/engines.ts"

/** Every engine: those of the files named `<name>.engine.ts`. */
export { engines }

/**
 * The engine of a connection, by its target. Throws a `RefusedError` when this version does not have
 * it.
 */
export function engineOf(target: ConnectionTarget): Engine {
  return findEngine(engines, target.engine ?? defaultEngineId)
}

/** The types of the database of a connection, those that it defines included. */
export function typesOf(connection: Connection): TypeRegistry {
  return engineOf(connection.target).types(connection.types)
}

/** The engine of what has no connection, such as a text that is typed before there is one. */
export function defaultEngine(): Engine {
  return findEngine(engines, defaultEngineId)
}
