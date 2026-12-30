import type { CatalogSnapshot, RelationRef } from "./catalog.ts"
import type { RequestOptions } from "./connection.ts"
import type { PgError } from "./errors.ts"
import type { Value } from "./result.ts"

/** What to write in a column: a value in text format, or the default of the column. */
export type NewValue =
  { readonly kind: "value"; readonly value: Value } | { readonly kind: "default" }

/** The value a column had when its row was read. */
export interface OriginalValue {
  readonly column: string
  readonly value: Value
}

/** One column set by a change. */
export interface Assignment {
  readonly column: string
  readonly to: NewValue
}

/** One column modified by an update. */
export interface CellEdit extends Assignment {
  /** The value it replaces, used to notice that the row changed elsewhere. */
  readonly from: Value
}

/** A row to add. Columns left out take their default. */
export interface InsertChange {
  readonly kind: "insert"
  /** Unique in the queue. */
  readonly id: string
  readonly relation: RelationRef
  readonly values: readonly Assignment[]
}

/** A row to modify. */
export interface UpdateChange {
  readonly kind: "update"
  /** Unique in the queue. */
  readonly id: string
  readonly relation: RelationRef
  /** The primary key of the row, as it was read. */
  readonly key: readonly OriginalValue[]
  readonly edits: readonly CellEdit[]
}

/** A row to delete. */
export interface DeleteChange {
  readonly kind: "delete"
  /** Unique in the queue. */
  readonly id: string
  readonly relation: RelationRef
  /** The primary key of the row, as it was read. */
  readonly key: readonly OriginalValue[]
  /** The other values that were read, used to notice that the row changed elsewhere. */
  readonly original: readonly OriginalValue[]
}

/** A modification that waits in the queue until the user applies it. */
export type Change = InsertChange | UpdateChange | DeleteChange

/** Options of `DataService.apply`. */
export interface ApplyOptions extends RequestOptions {
  /**
   * The tables and foreign keys the statements are made from. Give those of the review, so that what
   * the user read is what runs. Without them, they are those of the catalog service.
   */
  readonly catalog?: Pick<CatalogSnapshot, "relations" | "foreignKeys">
}

/** A row as the server holds it after its change. */
export interface AppliedChange {
  readonly changeId: string
  /** Every column of the row, or null when it was deleted. */
  readonly row: readonly OriginalValue[] | null
}

/**
 * Why a queue was not applied: the row changed or vanished meanwhile (`conflict`), the server
 * refused a value (`constraint`) or the user (`permission`), or anything else (`error`).
 */
export type ApplyProblem = "conflict" | "constraint" | "permission" | "error"

/** Which problem an error of the server is, when it stops a queue. */
export function applyProblemOf({ code }: PgError): ApplyProblem {
  if (code === "42501") {
    return "permission"
  }
  // Class 23 is for constraints, and class 22 for values the type of the column does not take.
  return code.startsWith("23") || code.startsWith("22") ? "constraint" : "error"
}

/** Names the change that failed. Nothing was written, for it or for the others. */
export interface ApplyFailure {
  readonly ok: false
  /** Null when no single change is at fault, as when `COMMIT` fails. */
  readonly changeId: string | null
  readonly problem: ApplyProblem
  /** A sentence for the user. */
  readonly message: string
  /** The column at fault, when it is known. */
  readonly column: string | null
  /** What the server said. Null when it said nothing, as for a conflict. */
  readonly error: PgError | null
}

/** The outcome of applying a queue: every change was written, or none. */
export type ApplyResult =
  { readonly ok: true; readonly applied: readonly AppliedChange[] } | ApplyFailure
