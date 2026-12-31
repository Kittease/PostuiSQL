import type { ListState } from "../components/list.ts"
import type { HistoryEntry } from "./entries.ts"

/** A statement to pick, as it was run last. */
export interface HistoryRow {
  readonly entry: HistoryEntry
  /** The statement on one line, which is what the filter looks in. */
  readonly line: string
}

/** The statements of a profile, open over the panels. */
export interface HistoryPicker {
  /** The name of the profile. */
  readonly profile: string
  /** The file that the statements are in. */
  readonly path: string
  /** Each statement once, the newest first. */
  rows: readonly HistoryRow[]
  /** The rows that match, with their index in `rows` as id. */
  readonly list: ListState
  /** What is typed to filter them. */
  pattern: string
}

/** What was added to a file since its size was last checked. */
export interface HistoryGrowth {
  readonly path: string
  statements: number
  characters: number
}

/** The history of the statements that were run. */
export interface HistoryState {
  /** What is open, or null. `state.searching` gives it the keys. */
  picker: HistoryPicker | null
  /** Null until a statement is recorded: the file can already be too large. */
  growth: HistoryGrowth | null
  /** Whether the user knows that the history cannot be written. */
  reported: boolean
}

/** Before anything is recorded. */
export function createHistoryState(): HistoryState {
  return { picker: null, growth: null, reported: false }
}
