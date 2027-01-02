import type { Profile, ScopedRef, UnsavedServer } from "../../core/index.ts"
import { createList, type ListState } from "../components/list.ts"

/** The files are the same whatever is connected. */
export const shared = true

/** A connection that the environment or a `.env` file gives. It is in no file of PostuiSQL. */
export interface TemporaryProfile {
  /** Where it comes from: `DATABASE_URL`, `.env` or `../.env`. */
  readonly name: string
  readonly server: UnsavedServer
}

/** The saved profiles, as the first panel shows them. */
export interface ProfilesState {
  status: "loading" | "ready" | "failed"
  items: readonly Profile[]
  /** What is offered after the saved profiles, or null. */
  temporary: TemporaryProfile | null
  /**
   * Whether `temporary` is the connection that a URL opened, and not an offer: it is then only there
   * while several connections are open.
   */
  isFromUrl: boolean
  /** One row for each profile, in the same order, then one for the temporary one. */
  list: ListState
  /** The profile to put the cursor on when they are read, or null for the first one. */
  wanted: ScopedRef | null
}

/** The profiles before they are read. */
export function createProfilesState(): ProfilesState {
  return {
    status: "loading",
    items: [],
    temporary: null,
    isFromUrl: false,
    list: createList(),
    wanted: null,
  }
}
