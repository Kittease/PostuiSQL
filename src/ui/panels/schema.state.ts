import type { CatalogSnapshot, Relation } from "../../core/index.ts"
import { createList, type ListState } from "../components/list.ts"

/** The schemas and relations of the database, as the second panel shows them. */
export interface SchemaState {
  /** `disconnected` until there is a connection. A failed refresh keeps `ready`, and the tree. */
  status: "disconnected" | "loading" | "ready" | "failed"
  /** What was read last, system schemas included, or null. */
  snapshot: CatalogSnapshot | null
  /** Whether the schemas of the engine itself are listed. */
  system: boolean
  /** One branch for each schema, with its relations. */
  list: ListState
  /** What each row is about, in the same order: null for a schema. */
  relations: readonly (Relation | null)[]
  /** How many reads were started. What an earlier one gives is dropped. */
  reads: number
  /** Whether the last read is not over. */
  reading: boolean
}

/** The panel before anything is connected. */
export function createSchemaState(): SchemaState {
  return {
    status: "disconnected",
    snapshot: null,
    system: false,
    list: createList(),
    relations: [],
    reads: 0,
    reading: false,
  }
}
