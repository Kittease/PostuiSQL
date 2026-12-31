import { type ConnectionTarget, defaultEngineId, type Engine, findEngine } from "../core/index.ts"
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
