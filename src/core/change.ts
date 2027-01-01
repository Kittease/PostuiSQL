import type { CatalogSnapshot, RelationRef } from "./catalog.ts"
import type { RequestOptions } from "./connection.ts"
import type { ServerError } from "./errors.ts"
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
  /** The primary key of the row, as it was read, or its `Relation.rowNumber`. */
  readonly key: readonly OriginalValue[]
  readonly edits: readonly CellEdit[]
  /**
   * Every value of a row that only its number finds: that number can be the one of another row by
   * now. Absent for a row with a primary key.
   */
  readonly original?: readonly OriginalValue[]
}

/** A row to delete. */
export interface DeleteChange {
  readonly kind: "delete"
  /** Unique in the queue. */
  readonly id: string
  readonly relation: RelationRef
  /** The primary key of the row, as it was read, or its `Relation.rowNumber`. */
  readonly key: readonly OriginalValue[]
  /** The other values that were read, used to notice that the row changed elsewhere. */
  readonly original: readonly OriginalValue[]
}

/** A modification that waits in the queue until the user applies it. */
export type Change = InsertChange | UpdateChange | DeleteChange

/** The part of the catalog that tells the types of the columns and the order of the tables. */
export type ChangeCatalog = Pick<CatalogSnapshot, "relations" | "foreignKeys">

/** One statement of a change set. It must affect exactly one row. */
export interface ChangeStatement {
  readonly kind: Change["kind"]
  readonly relation: RelationRef
  /** The changes it writes, in the order of the queue: several when they are about one row. */
  readonly changeIds: readonly string[]
  /** What to send, with a parameter for each value. No semicolon at the end. */
  readonly sql: string
  readonly params: readonly Value[]
  /** The column each of `params` is written to or compared with. */
  readonly paramColumns: readonly string[]
  /** What to show: `sql` with each parameter written as a literal. */
  readonly display: string
  /** The primary key of the row, or empty for an insert. */
  readonly key: readonly OriginalValue[]
  /** The values it expects in the other columns. No row matches when one of them changed. */
  readonly original: readonly OriginalValue[]
}

/** The statements that write a queue, in the order to run them. */
export interface ChangeSet {
  readonly statements: readonly ChangeStatement[]
  /** Sentences for the user, about an order that may not suit the foreign keys. */
  readonly warnings: readonly string[]
}

/** A query, with the values of its parameters. */
export interface ComparisonQuery {
  readonly sql: string
  readonly params: readonly Value[]
}

/** Options of `DataService.apply`. */
export interface ApplyOptions extends RequestOptions {
  /**
   * The tables and foreign keys the statements are made from. Give those of the review, so that what
   * the user read is what runs. Without them, they are those of the catalog service.
   */
  readonly catalog?: ChangeCatalog
}

/** A row as the server holds it after its change. */
export interface AppliedChange {
  readonly changeId: string
  /**
   * Every column of the row, or null when it was deleted. Empty when it was written but could not be
   * found again, by an engine that has to read it: a trigger can give it another key, for example.
   */
  readonly row: readonly OriginalValue[] | null
}

/**
 * Why a queue was not applied: the row changed or vanished meanwhile (`conflict`), the server
 * refused a value (`constraint`) or the user (`permission`), or anything else (`error`).
 */
export type ApplyProblem = "conflict" | "constraint" | "permission" | "error"

/** Which problem an error of the server is, when it stops a queue. */
export function applyProblemOf({ problem }: ServerError): ApplyProblem {
  if (problem === "permission") {
    return "permission"
  }
  return problem === "constraint" || problem === "value" ? "constraint" : "error"
}

/**
 * Names the change that failed. Nothing was written, for it or for the others, unless `written` says
 * otherwise.
 */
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
  readonly error: ServerError | null
  /**
   * The changes that stay written all the same, in tables that cannot undo them
   * (`Relation.withoutRollback`). `message` says so. They must not be applied again. Absent when
   * everything was undone.
   */
  readonly written?: readonly AppliedChange[]
}

/**
 * The outcome of applying a queue: every change was written, or none but those that `written` of the
 * failure has.
 */
export type ApplyResult =
  { readonly ok: true; readonly applied: readonly AppliedChange[] } | ApplyFailure
