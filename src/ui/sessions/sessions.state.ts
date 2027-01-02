import type { Connection, ServerSession, SessionRules } from "../../core/index.ts"
import type { ListState } from "../components/list.ts"

/** A session as it is shown. */
export interface SessionRow {
  /** What the list follows it by. A number alone can be given to another session. */
  readonly id: string
  readonly session: ServerSession
  /**
   * The statement that may be shown, copied and opened. Null when there is none, and when it seems to
   * hold a password: `session.statement` then has it, which nothing but the engine may read.
   */
  readonly sql: string | null
}

/** The sessions of a server, open over the panels. */
export interface SessionsView {
  readonly rules: SessionRules
  /** Every session of the last list that was read, in its order. */
  rows: readonly SessionRow[]
  /** Those that are shown, as `layRows` writes them. */
  readonly list: ListState
  /** The titles of the columns of the list. */
  header: string
  /** How many columns the rows were laid out for. */
  columns: number
  /** What the account cannot see, in sentences, or null. */
  missing: string | null
  /** Whether the processes of the server are shown too. */
  showsServer: boolean
  /** When the last list was read, by the clock of the services, or null before the first one. */
  readAt: number | null
  /** Why the last reading failed, as a sentence, or null when it worked. */
  failure: string | null
  /** The connection of the view, or null as long as it is not open. */
  own: Connection | null
  /** Why it could not be opened, as a sentence. The one of the user is then used while it is free. */
  refusal: string | null
  /** Whether a list is being read, or the connection opened for it. */
  reading: boolean
  /** Forgets the next reading, or null when none is planned. */
  unschedule: (() => void) | null
  /** Aborted when the view closes. */
  readonly closing: AbortController
}

/** What is open, or null: nothing of the view exists before. */
export type SessionsState = SessionsView | null

/** The sessions are not shown when the app starts. */
export function createSessionsState(): SessionsState {
  return null
}
