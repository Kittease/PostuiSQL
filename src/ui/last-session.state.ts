import type { RelationRef, ScopedRef } from "../core/index.ts"

/** What was open when PostuiSQL was last used. */
export interface LastSession {
  readonly profile: ScopedRef
  /** The `.postuisql` directory of a repository profile, as another one can have the same name. */
  readonly repository: string | null
  /** The table that was open, or null. */
  readonly table: RelationRef | null
}

/** The last session, as it is in its file. */
export interface LastSessionState {
  /** Null before it is read, and when there is none. */
  last: LastSession | null
  /** The table that is being opened again, or null. */
  reopening: RelationRef | null
  /** Whether the user was told that it cannot be saved. */
  reported: boolean
}

/** The last session before its file is read. */
export function createLastSessionState(): LastSessionState {
  return { last: null, reopening: null, reported: false }
}
