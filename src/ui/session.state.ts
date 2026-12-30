import type { Connection, SessionOptions } from "../core/index.ts"
import type { Secret } from "../pg/secret.ts"

/** The connection of the interface, and what the user answered about passwords. */
export interface SessionState {
  /** The connection to `state.profile`, or null when there is none. */
  connection: Connection | null
  /** The password that opened it, for the other databases of the server, or null without one. */
  password: Secret | null
  /** The options it was opened with, for the same use. */
  options: SessionOptions
  /** The name of the profile that is being connected to, for another database too, or null. */
  connecting: string | null
  /** The profiles whose password the user chose not to save, by scope and name. */
  readonly declined: Set<string>
  /** Whether the user was told that there is no keychain. */
  keychainReported: boolean
  /** Whether the interface is closed: a connection that opens later is not kept. */
  ended: boolean
  /** Called each time the connection is replaced or closed. Add to them with `followConnection`. */
  readonly followers: (() => void)[]
}

/** The session before anything is connected. */
export function createSessionState(): SessionState {
  return {
    connection: null,
    password: null,
    options: {},
    connecting: null,
    declined: new Set<string>(),
    keychainReported: false,
    ended: false,
    followers: [],
  }
}
