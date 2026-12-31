import { createList, type ListState } from "../components/list.ts"
import type { PlanRow } from "./plan-rows.ts"

/** A plan, and the statement it is about. */
export interface ShownPlan {
  /** The statement as the user wrote it. */
  readonly sql: string
  /** Whether the statement ran to be measured. Otherwise there are only estimates. */
  readonly analyzed: boolean
  /** The answer of the server, which is what is copied. */
  readonly text: string
  /** The rows of `list`, in the same order. Null for the title of a query. */
  readonly rows: readonly (PlanRow | null)[]
}

/** What the Explain tab shows of a buffer. */
export interface ExplainState {
  /** The last plan that was read for it on this connection, or null. */
  shown: ShownPlan | null
  /** The nodes of the plan. */
  list: ListState
}

/** Before any plan is read. */
export function createExplainState(): ExplainState {
  return { shown: null, list: createList() }
}
