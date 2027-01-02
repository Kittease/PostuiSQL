// How tables, columns, indexes and constraints are changed from forms, whatever the engine: what a form
// asks for, what it can offer, and the SQL that does it.
import type {
  ForeignKey,
  ForeignKeyAction,
  Relation,
  RelationDetail,
  RelationRef,
} from "./catalog.ts"
import type { Connection, ServerInfo } from "./connection.ts"
import type { ServerError } from "./errors.ts"

/** Who gives the number of a row: always the server, or the server when we give none. */
export type IdentityKind = "always" | "by-default"

/** A column to create. Its type, its default and its expression are SQL, as the user typed them. */
export interface NewColumn {
  readonly name: string
  /** Such as `numeric(10,2)`. */
  readonly type: string
  readonly nullable: boolean
  /** Null for none, and when the server numbers or computes the column. */
  readonly defaultValue: string | null
  /** Null when the server does not number the column. */
  readonly identity: IdentityKind | null
  /** What the server computes the column from, or null when it does not. */
  readonly expression: string | null
}

/** The default that a column receives. */
export interface NewDefault {
  /** As SQL, or null to leave the column without one. */
  readonly sql: string | null
}

/** What changes in a column. Null for what stays as it is. */
export interface ColumnEdits {
  readonly name: string | null
  readonly type: string | null
  /** The SQL that gives the new value from the old one. Null to let the server convert it. */
  readonly convertWith: string | null
  readonly nullable: boolean | null
  readonly defaultValue: NewDefault | null
}

/** One of the things that an index sorts. */
export interface NewIndexKey {
  /** Whether `text` is the name of a column, not quoted, or SQL. */
  readonly kind: "column" | "expression"
  readonly text: string
  readonly descending: boolean
}

/** An index to create. */
export interface NewIndex {
  /** Null to let the engine choose one. */
  readonly name: string | null
  readonly unique: boolean
  /** One of `StructureOffers.indexMethods`, or null for the one of the server. */
  readonly method: string | null
  readonly keys: readonly NewIndexKey[]
  /** The condition of the rows that are indexed, as SQL, or null for all of them. */
  readonly condition: string | null
}

/** A constraint to create. Without a name, the engine chooses one. */
export type NewConstraint =
  | {
      readonly kind: "primary-key"
      readonly name: string | null
      readonly columns: readonly string[]
    }
  | {
      readonly kind: "unique"
      readonly name: string | null
      readonly columns: readonly string[]
    }
  | {
      readonly kind: "check"
      readonly name: string | null
      /** The condition, as SQL, without `CHECK` and its parentheses. */
      readonly condition: string
    }
  | {
      readonly kind: "foreign-key"
      readonly name: string | null
      readonly columns: readonly string[]
      readonly to: RelationRef
      /** In the order of `columns`. */
      readonly referencedColumns: readonly string[]
      readonly onUpdate: ForeignKeyAction
      readonly onDelete: ForeignKeyAction
    }

/** What a constraint is. */
export type ConstraintKind = NewConstraint["kind"]

/** What a form asks for. Write each one as a full literal, in the order of its type. */
export type StructureChange =
  | {
      readonly kind: "create-table"
      readonly relation: RelationRef
      readonly columns: readonly NewColumn[]
      readonly constraints: readonly NewConstraint[]
    }
  | { readonly kind: "rename-table"; readonly relation: RelationRef; readonly name: string }
  | { readonly kind: "drop-table"; readonly relation: RelationRef }
  | { readonly kind: "add-column"; readonly relation: RelationRef; readonly column: NewColumn }
  | {
      readonly kind: "change-column"
      readonly relation: RelationRef
      /** The name that it has now. */
      readonly column: string
      readonly to: ColumnEdits
    }
  | { readonly kind: "drop-column"; readonly relation: RelationRef; readonly column: string }
  | { readonly kind: "add-index"; readonly relation: RelationRef; readonly index: NewIndex }
  | { readonly kind: "drop-index"; readonly relation: RelationRef; readonly name: string }
  | {
      readonly kind: "add-constraint"
      readonly relation: RelationRef
      readonly constraint: NewConstraint
    }
  | {
      readonly kind: "drop-constraint"
      readonly relation: RelationRef
      readonly name: string
      readonly of: ConstraintKind
    }

/** A table as the catalog knows it, when a form is opened on it. */
export interface TableParts {
  readonly relation: Relation
  readonly detail: RelationDetail
  /** Those that the table holds, and those of other tables that point to it. */
  readonly foreignKeys: readonly ForeignKey[]
}

/** One statement of a plan. */
export interface PlannedStatement {
  /** A single statement, without a semicolon at its end. */
  readonly sql: string
  /** False for what only prepares the others, such as `SET LOCAL`. The history leaves it out. */
  readonly changes: boolean
}

/** A definition that must still be the same when a plan runs. */
export interface ExpectedText {
  /** A query of one row, whose last column is the text, such as `SHOW CREATE TABLE`. */
  readonly sql: string
  /** What it gave when the plan was made. */
  readonly text: string
}

/** The SQL of a change, and what to say before it runs. The user sees all that it sends. */
export interface StructurePlan {
  /** The settings of the session, outside of the transaction. One statement each. */
  readonly before: readonly string[]
  readonly statements: readonly PlannedStatement[]
  /**
   * A query that must give no new row once `statements` ran, such as the rows that break a foreign
   * key. It also runs before them, to know the rows that were there already. Null for none.
   */
  readonly check: string | null
  /** Puts the settings back. It also runs after a failure and after a cancel. One statement each. */
  readonly after: readonly string[]
  /** Whether `unchanged`, `statements` and `check` run in one transaction. */
  readonly transaction: boolean
  /** What must not have moved since the form was opened. Null when nothing depends on it. */
  readonly unchanged: ExpectedText | null
  /** What is lost for good, as sentences: the rows of a column, an index that goes with it. */
  readonly losses: readonly string[]
  /** What others notice while it runs, and what can change without an error, as sentences. */
  readonly warnings: readonly string[]
  /**
   * What to say when the wait for a lock ended, as a sentence that names the tables: `public.orders is
   * used by another session.` What stays is added to it. Null or absent to say what the server said.
   */
  readonly inUse?: string | null
}

/** The forms that can have less on one engine than on another. */
export type StructureForm = "new-column" | "change-column" | "index" | ConstraintKind

/** Something that an engine does not have. */
export interface MissingOffer {
  readonly form: StructureForm
  /** For the user, such as `MySQL has no index on a part of the rows.` */
  readonly sentence: string
}

/** What the forms of an engine have. What is not offered is not a field. */
export interface StructureOffers {
  /** The types to suggest. Any other text can be typed. */
  readonly types: readonly string[]
  /** How the server can number a new column. Empty when it cannot. */
  readonly identities: readonly IdentityKind[]
  /** Whether a new column can be computed from others. */
  readonly computedColumns: boolean
  /** Whether a change of type can say how to convert the values. */
  readonly conversions: boolean
  /** The constraints that can be added and dropped. */
  readonly constraints: readonly ConstraintKind[]
  /** What a foreign key can do to the rows that reference another. */
  readonly foreignKeyActions: readonly ForeignKeyAction[]
  /** The methods of an index, the usual one first. Empty when the server has nothing to choose. */
  readonly indexMethods: readonly string[]
  readonly indexExpressions: boolean
  /** Whether an index can have only a part of the rows. */
  readonly indexConditions: boolean
  /** What to say below the fields of a form about those that it does not have. */
  readonly missing: readonly MissingOffer[]
}

/** Options of what changes a table. */
export interface StructureOptions {
  /** Aborting it cancels what runs. */
  readonly signal?: AbortSignal | undefined
}

/** How an engine changes its tables. */
export interface StructureRules {
  /** What the forms have. The version of the server decides too. */
  readonly offers: (server: ServerInfo) => StructureOffers
  /**
   * Writes the SQL of a change. It can ask the server for what the catalog does not have, and changes
   * nothing. Rejects with a `RefusedError`, whose message is for the user, when the engine cannot do
   * it.
   *
   * @param table the table that changes, or null for a new one.
   */
  readonly plan: (
    connection: Connection,
    change: StructureChange,
    table: TableParts | null,
    options?: StructureOptions,
  ) => Promise<StructurePlan>
}

/** Why a plan stopped, and what stays of it. */
export interface StructureFailure {
  readonly ok: false
  /** Sentences for the user, which also say what stays. */
  readonly message: string
  /** The place in `StructurePlan.statements` of the one that failed. Null when it is none of them. */
  readonly statement: number | null
  /**
   * How many statements that change something had run, and stay. Always 0 in a transaction. They are
   * the first ones of the plan.
   */
  readonly kept: number
  /** What the server said. Null when it said nothing, as when `check` gave a row. */
  readonly error: ServerError | null
}

/** The outcome of a plan. */
export type StructureResult =
  | {
      readonly ok: true
      /** A sentence when the settings of the session could not be put back, or null. */
      readonly warning: string | null
    }
  | StructureFailure

/** What to say when the connection is lost and nobody knows whether the table was changed. */
export const uncertainStructure =
  "The connection was lost while the table was being changed. The table may have been changed: read its structure again before you try again."
