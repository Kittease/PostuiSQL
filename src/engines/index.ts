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

/** The engines other than `defaultEngine`, by their name. */
export function otherEngines(): readonly Engine[] {
  return engines
    .filter(({ id }) => id !== defaultEngineId)
    .toSorted((a, b) => (a.name < b.name ? -1 : 1))
}

/** Whether the database of a target is a file, whose path is then its `database`. */
export function isFile(target: ConnectionTarget): boolean {
  return engineOf(target).profile.files !== null
}

/** Whether the engine of a target knows passwords. Without them, never look for one. */
export function hasPassword(target: ConnectionTarget): boolean {
  return engineOf(target).profile.fields.includes("password")
}

/**
 * The engine whose URLs start as this text does, or null when it starts as none of them. The slashes
 * can only be left out for a file, as in `sqlite:notes.db`.
 */
export function engineOfUrl(text: string): Engine | null {
  const start = /^([a-z][a-z0-9+.-]*):(\/\/)?/i.exec(text)
  const scheme = start?.[1]?.toLowerCase()
  if (scheme === undefined) {
    return null
  }
  const engine = engines.find(({ profile }) => profile.urlSchemes.includes(scheme)) ?? null
  return engine?.profile.files === null && start?.[2] === undefined ? null : engine
}

/** What the URL of a server must start with, as a sentence. */
export function urlRule(): string {
  const starts = [defaultEngine(), ...otherEngines()]
    .filter(({ profile }) => profile.files === null)
    .flatMap(({ profile }) => profile.urlSchemes.map((name) => `${name}://`))
  return `A connection URL must start with ${listOf(starts)}.`
}

/** Names in a sentence: `a, b or c`. */
export function listOf(names: readonly string[]): string {
  const last = names.at(-1) ?? ""
  return names.length < 2 ? last : `${names.slice(0, -1).join(", ")} or ${last}`
}
