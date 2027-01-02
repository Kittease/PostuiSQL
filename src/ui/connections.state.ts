import type { Scope } from "../core/index.ts"

/** Each connection shows the others. */
export const shared = true

/**
 * What an open connection is up to: the first of these that is true, or nothing. It has a question
 * that waits for the user, something runs, a transaction is open, or changes are queued.
 */
export type ConnectionMark = "question" | "running" | "transaction" | "queued"

/** What may be known of a connection from any other one: neither its state nor the connection itself. */
export interface OpenConnection {
  /** The number of its workspace, for `App.workspaces`. */
  readonly id: number
  /** What the interface calls it, as in `shop-local` or `shop-local/analytics`. */
  readonly name: string
  /** The scope of its profile. Null when it comes from a URL, and while it first connects. */
  readonly scope: Scope | null
  readonly readOnly: boolean
  /** Whether it is the one on the screen. */
  readonly isShown: boolean
  readonly mark: ConnectionMark | null
}

/** The connections that are open or opening. */
export interface ConnectionsState {
  /** In the order in which they were opened. Only the shell replaces them, before each frame. */
  items: readonly OpenConnection[]
}

/** No connection is open when the app starts. */
export function createConnectionsState(): ConnectionsState {
  return { items: [] }
}
