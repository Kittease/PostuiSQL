/** Names a relation: a table, a view or a materialized view. Not quoted. */
export interface RelationRef {
  readonly schema: string
  readonly name: string
}

/**
 * Keeps only the name of a relation. Use it to pass a `Relation` where a `RelationRef` is
 * expected: the native build copies an object that changes type, and this makes the copy explicit.
 */
export function relationRef(relation: Relation): RelationRef {
  return { schema: relation.schema, name: relation.name }
}

/** A namespace of the database. */
export interface Schema {
  readonly name: string
  /** True for those of PostgreSQL itself, such as `pg_catalog`. */
  readonly system: boolean
}

/** What a relation is. */
export type RelationKind =
  "table" | "partitioned-table" | "foreign-table" | "view" | "materialized-view"

/** A column of a relation. */
export interface Column {
  /** Its position in the catalog (`attnum`), from 1. Dropped columns leave holes. */
  readonly number: number
  readonly name: string
  readonly typeOid: number
  /** The type as SQL writes it, such as `numeric(10,2)`. */
  readonly typeName: string
  readonly nullable: boolean
  /** The SQL of the default, or null when there is none. */
  readonly defaultValue: string | null
  /** Whether the server numbers the rows, and whether it accepts a number of ours. */
  readonly identity: "always" | "by-default" | null
  /** True when the server computes the value from other columns. */
  readonly generated: boolean
}

/** A primary key or a unique constraint. */
export interface Key {
  readonly name: string
  /** In the order of the constraint. */
  readonly columns: readonly string[]
}

/**
 * What finds the rows of a table without a primary key: a number that the engine gives to each, which
 * is in no column, such as the `rowid` of SQLite. It can be given again to another row, once the first
 * one is deleted or the file is packed: it only names a row together with all the values of the row.
 */
export interface RowNumber {
  /** How SQL names it. */
  readonly name: string
  /** `Field.columnNumber` of a result that has it: a negative one, as for any system column. */
  readonly number: number
}

/** What the server does to the referencing rows when the referenced one changes. */
export type ForeignKeyAction = "no-action" | "restrict" | "cascade" | "set-null" | "set-default"

/** A reference from a relation to another, or to itself. */
export interface ForeignKey {
  readonly name: string
  /** The relation that holds the reference. */
  readonly from: RelationRef
  readonly columns: readonly string[]
  /** The relation it points to. */
  readonly to: RelationRef
  /** The columns pointed to, in the order of `columns`. */
  readonly referencedColumns: readonly string[]
  readonly onUpdate: ForeignKeyAction
  readonly onDelete: ForeignKeyAction
}

/** What a policy is about, as SQL names it. */
export type PolicyCommand = "ALL" | "SELECT" | "INSERT" | "UPDATE" | "DELETE"

/** A row level security policy of a table: which rows some roles can read or write. */
export interface Policy {
  readonly name: string
  /** One permissive policy is enough to reach a row, but a restrictive one must always agree. */
  readonly permissive: boolean
  /** Sorted by name. Only `public` when it is for every role. */
  readonly roles: readonly string[]
  readonly command: PolicyCommand
  /** The condition on the rows that exist, as SQL, or null when there is none. */
  readonly using: string | null
  /** The condition on the rows that are written, as SQL, or null when there is none. */
  readonly check: string | null
}

/** Which rows of a table each role can reach. */
export interface RowSecurity {
  /** Whether the policies are applied. Without any policy, no row is reached then. */
  readonly enabled: boolean
  /** Whether they are applied to the owner of the table too, once enabled. */
  readonly forced: boolean
  /** Sorted by name. A table can have some while its row security is disabled. */
  readonly policies: readonly Policy[]
}

/** Whether there is something to say of the row security of a table. */
export function hasRowSecurity({ enabled, policies }: RowSecurity): boolean {
  return enabled || policies.length > 0
}

/** A table, a view or a materialized view, with what editing and completion need. */
export interface Relation extends RelationRef {
  readonly oid: number
  readonly kind: RelationKind
  /** The estimate of the planner, or null when there is none, as for a view. */
  readonly estimatedRows: number | null
  /** In the order of the table. */
  readonly columns: readonly Column[]
  readonly primaryKey: Key | null
  readonly uniqueKeys: readonly Key[]
  readonly rowSecurity: RowSecurity
  /** Null or absent for a table with a primary key, and where nothing finds the rows. */
  readonly rowNumber?: RowNumber | null
  /**
   * What stores the rows, such as `MyISAM`, when it cannot undo a change: what a transaction wrote
   * there stays when the rest is rolled back. Null or absent for any other table.
   */
  readonly withoutRollback?: string | null
}

/** An index of a table. */
export interface Index {
  readonly name: string
  readonly unique: boolean
  /** True for the index behind the primary key. */
  readonly primary: boolean
  /** The access method, such as `btree`. */
  readonly method: string
  /** What is indexed, as SQL: column names or expressions, with their order. */
  readonly keys: readonly string[]
  /** The full `CREATE INDEX` statement. */
  readonly definition: string
  /**
   * The condition of the rows that are indexed, as SQL, or null for all of them. Absent when it can be
   * read in `definition`, after `USING`.
   */
  readonly condition?: string | null
}

/** A check constraint of a table. */
export interface CheckConstraint {
  readonly name: string
  /** As SQL, such as `CHECK (total >= 0)`. */
  readonly definition: string
}

/** A trigger of a table. */
export interface Trigger {
  readonly name: string
  readonly enabled: boolean
  /** The full `CREATE TRIGGER` statement. */
  readonly definition: string
}

/** An enum type and its labels. */
export interface EnumType {
  readonly oid: number
  readonly schema: string
  readonly name: string
  /** In the order that sorts them. */
  readonly labels: readonly string[]
}

/** The part of a relation that is only read when it is looked at. */
export interface RelationDetail {
  readonly indexes: readonly Index[]
  readonly checks: readonly CheckConstraint[]
  readonly triggers: readonly Trigger[]
}

/** The content of a database at one moment. */
export interface CatalogSnapshot {
  readonly database: string
  readonly schemas: readonly Schema[]
  /** Sorted by schema, then by name. */
  readonly relations: readonly Relation[]
  readonly foreignKeys: readonly ForeignKey[]
  readonly enums: readonly EnumType[]
  /** The schemas whose relations can be named without their schema, in order. */
  readonly searchPath: readonly string[]
  /**
   * The `oid` of the tables that the engine keeps for itself and that `relations` leaves out. A query
   * can read them, and nothing in them can be changed. Absent when `relations` has all of them.
   */
  readonly unlisted?: readonly number[]
}
