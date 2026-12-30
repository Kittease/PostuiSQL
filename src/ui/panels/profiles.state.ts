import type { Profile } from "../../core/index.ts"
import { createList, type ListState } from "../components/list.ts"

/** The saved profiles, as the first panel shows them. */
export interface ProfilesState {
  status: "loading" | "ready" | "failed"
  items: readonly Profile[]
  /** One row for each profile, in the same order. */
  list: ListState
}

/** The profiles before they are read. */
export function createProfilesState(): ProfilesState {
  return { status: "loading", items: [], list: createList() }
}
