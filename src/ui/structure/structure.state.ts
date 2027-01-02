import type { RelationRef } from "../../core/index.ts"
import { createList, type ListState } from "../components/list.ts"
import type { Ddl } from "./ddl.ts"
import type { StructureRow } from "./sections.ts"

/** What the Structure tab shows: how a table is made, or the columns of a result. */
export interface StructureState {
  /** What it is about, as text that only changes with it. Empty when there is nothing. */
  subject: string
  /** The table it is about, or null for a result. */
  relation: RelationRef | null
  /** `empty` when nothing is open and nothing was run. */
  status: "empty" | "loading" | "ready" | "failed"
  /** Why the table could not be read, as a sentence. */
  error: string
  /** Written in the border of the panel. */
  summary: string
  list: ListState
  /** What each row of the list has, in the same order: null for the titles of a section. */
  rows: readonly (StructureRow | null)[]
  /** The id of the section where the cursor goes to the next row that is new, or null. */
  seek: string | null
  /** Which read of the catalog the rows come from, as `state.schema.reads` counts them, or -1. */
  version: number
  /** Whether the user chose to see the SQL of tables. A new buffer takes the choice of the one it is opened from. */
  showsDdl: boolean
  /** The SQL that creates the table, or null until it is read. */
  ddl: Ddl | null
  /** Why the SQL could not be read, as a sentence, or an empty string. */
  ddlError: string
  /** As `version`, for the SQL. */
  ddlVersion: number
}

/** The tab before anything is open. */
export function createStructureState(): StructureState {
  return {
    subject: "",
    relation: null,
    status: "empty",
    error: "",
    summary: "",
    list: createList(),
    rows: [],
    seek: null,
    version: -1,
    showsDdl: false,
    ddl: null,
    ddlError: "",
    ddlVersion: -1,
  }
}
