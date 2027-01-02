import type { ActiveProfile, Connection, Secret, SessionOptions } from "../core/index.ts"

/** The connection of the interface. */
export interface SessionState {
  /** The connection to `state.profile`, or null when there is none. */
  connection: Connection | null
  /**
   * The number of `connection`, or 0 when there is none. Each one that opens has another, never used
   * again. Connecting again after the connection was lost keeps it: the database is the same.
   */
  connectionId: number
  /** The password that opened it, for the other databases of the server, or null without one. */
  password: Secret | null
  /** The options it was opened with, for the same use. */
  options: SessionOptions
  /** The name of the profile that is being connected to, for another database too, or null. */
  connecting: string | null
  /**
   * What takes the place of `state.profile` if it opens, or null: no other connection may open it
   * meanwhile. It is there from the key that asked for it until the connection is the one of the app.
   */
  opening: ActiveProfile | null
  /** Whether the user was told that they left the transaction that is open. */
  toldTransaction: boolean
  /** Whether the interface is closed: a connection that opens later is not kept. */
  ended: boolean
  /** Called each time the connection is replaced or closed. Add to them with `followConnection`. */
  readonly followers: (() => void)[]
}

/** The session before anything is connected. */
export function createSessionState(): SessionState {
  return {
    connection: null,
    connectionId: 0,
    password: null,
    options: {},
    connecting: null,
    opening: null,
    toldTransaction: false,
    ended: false,
    followers: [],
  }
}
