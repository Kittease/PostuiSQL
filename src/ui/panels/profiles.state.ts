import type { Profile, ScopedRef } from "../../core/index.ts"
import { createList, type ListState } from "../components/list.ts"

/** The saved profiles, as the first panel shows them. */
export interface ProfilesState {
  status: "loading" | "ready" | "failed"
  items: readonly Profile[]
  /** One row for each profile, in the same order. */
  list: ListState
  /** The profile to put the cursor on when they are read, or null for the first one. */
  wanted: ScopedRef | null
}

/** The profiles before they are read. */
export function createProfilesState(): ProfilesState {
  return { status: "loading", items: [], list: createList(), wanted: null }
}
