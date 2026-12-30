import type { Connection } from "../core/index.ts"

/** The connection of the interface, and what the user answered about passwords. */
export interface SessionState {
  /** The connection to `state.profile`, or null when there is none. */
  connection: Connection | null
  /** The name of the profile that is being connected to, or null. */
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
    connecting: null,
    declined: new Set<string>(),
    keychainReported: false,
    ended: false,
    followers: [],
  }
}
