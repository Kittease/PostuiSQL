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
  return engineWithId(target.engine)
}

/** The engine of an id, as a target has it: absent for PostgreSQL. Throws as `engineOf` does. */
export function engineWithId(id: string | undefined): Engine {
  return findEngine(engines, id ?? defaultEngineId)
}

/** The types of the database of a connection, those that it defines included. */
export function typesOf(connection: Connection): TypeRegistry {
  return engineOf(connection.target).types(connection.types)
}

/** The engine of what has no connection, such as a text that is typed before there is one. */
export function defaultEngine(): Engine {
  return findEngine(engines, defaultEngineId)
}

/** The engine whose URLs start as this text does, or null when it starts as none of them. */
export function engineOfUrl(text: string): Engine | null {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase()
  return scheme === undefined
    ? null
    : (engines.find(({ profile }) => profile.urlSchemes.includes(scheme)) ?? null)
}

/** What a URL must start with, as a sentence. */
export function urlRule(): string {
  const starts = engines.flatMap(({ profile }) => profile.urlSchemes.map((name) => `${name}://`))
  return `A connection URL must start with ${starts.join(" or ")}.`
}
