import type { Column } from "./catalog.ts"
import type { Codec } from "./codec.ts"
import type { Field } from "./result.ts"

/** What a column can be compared with. */
export type FilterOperator =
  "=" | "<>" | "<" | "<=" | ">" | ">=" | "LIKE" | "ILIKE" | "IN" | "IS NULL" | "IS NOT NULL"

/** What the values of a type become where they leave the grid, in a table block for example. */
export type ValueOutput = "boolean" | "whole-number" | "number" | "json" | "text"

/**
 * What a text says of its row to a reader: `plain` is the type that names are written in, and
 * `special` another type of text, which most often holds a code or an address.
 */
export type TextUse = "plain" | "special"

/**
 * The types of one database, by their number. Only the engine understands these numbers: ask here
 * instead of comparing them. `typesOf` of `src/engines` gives those of a connection.
 */
export interface TypeRegistry {
  /**
   * The codec of a type. One nobody described gives a codec of kind `unknown`. Look it up once
   * per column, not once per value.
   */
  readonly codec: (oid: number) => Codec
  /**
   * The number of a type named as in SQL, such as `int`, `varchar(20)[]` or `order_status`, or null
   * when there is none.
   */
  readonly oid: (name: string) => number | null
  /** What a condition can do with a column of the type, the most useful first. */
  readonly operators: (oid: number) => readonly FilterOperator[]
  /**
   * Whether rows can be sorted by the type, and `=` finds the value it is given. Without it, a value
   * is compared as text.
   */
  readonly isOrdered: (oid: number) => boolean
  /**
   * The labels of an enum, in their order, or null for another type. A domain is another type: the
   * fields of a result have the type under it.
   */
  readonly labels: (oid: number) => readonly string[] | null
  readonly output: (oid: number) => ValueOutput
  /**
   * The type of the elements of an array, or the one under it when that is a domain. Null for another
   * type, and for an array whose elements are not told apart: it is then a text like any other.
   */
  readonly elementOid: (oid: number) => number | null
  /** The type of a column of a result with its length or precision, such as `numeric(10,2)`. */
  readonly nameOf: (field: Field) => string
  /** Whether a column of a table holds text, and of which use. Null for another type. */
  readonly textUse: (column: Column) => TextUse | null
  /**
   * Why a value that was read cannot be written back or looked for, such as a text whose bytes are
   * not known: its row must not be changed by it. It follows the name of the column, as in
   * `note: its text has ...`, without a final period. Null when it can, as for most engines always.
   */
  readonly lockOf: (oid: number, value: string) => string | null
}
