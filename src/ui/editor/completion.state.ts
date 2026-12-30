import type { CatalogSnapshot } from "../../core/index.ts"
import type { Suggestion } from "../../sql/complete.ts"

/**
 * Why names are suggested: a character of a name or a dot was typed, a space was, or the user asked.
 */
export type CompletionTrigger = "name" | "space" | "forced"

/** The list of what can be typed at the cursor. */
export interface CompletionPopup {
  /** The best first; at least one. */
  readonly suggestions: readonly Suggestion[]
  /** What accepting replaces, as offsets in the text. */
  readonly start: number
  readonly end: number
  /** What is typed of the name, up to the cursor. */
  readonly typed: string
  /** The lines and the place of the cursor it was made for. It is not shown for any other. */
  readonly lines: readonly string[]
  readonly line: number
  readonly column: number
  /** The index of the suggestion that would be accepted. */
  highlighted: number
}

/** The names of the database, and the profile they were read with. */
export interface KnownCatalog {
  /** The scope and the name of the profile, and the database in use. */
  readonly profile: string
  readonly snapshot: CatalogSnapshot
}

/** What completes names in the SQL editor. */
export interface CompletionState {
  /** Read it with `shownPopup`, which leaves out one that is no longer about the cursor. */
  popup: CompletionPopup | null
  /** Why names were last suggested, or null when the user went on to something else. */
  trigger: CompletionTrigger | null
  /** The last catalog that was read. It can be the one of another connection. */
  catalog: KnownCatalog | null
  /** The profile whose catalog is being read, or null. */
  loading: string | null
  /** The profile whose catalog could not be read: only the user makes it read again. */
  failed: string | null
}

/** Nothing is suggested when the app starts. */
export function createCompletionState(): CompletionState {
  return { popup: null, trigger: null, catalog: null, loading: null, failed: null }
}
