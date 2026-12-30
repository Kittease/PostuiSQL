/**
 * A value as the server writes it in text format, or null for SQL NULL.
 *
 * Nothing is converted on the way: a boolean is `t` or `f`, a bigint keeps all its digits and an
 * array is `{a,b}`. The type codecs turn it into something to draw, using the type of its field.
 */
export type Value = string | null

/** The values of one row, in the order of the fields of its result. */
export type Row = readonly Value[]

/** Describes one column of a result, as reported by the server. */
export interface Field {
  readonly name: string
  readonly typeOid: number
  /** Holds the length or precision of the type, such as the 10,2 of `numeric(10,2)`; -1 if none. */
  readonly typeModifier: number
  /** The relation the values come from, or 0 when the column is computed. */
  readonly tableOid: number
  /** The number of the source column in that relation (`Column.number`), or 0 when computed. */
  readonly columnNumber: number
}

/** A message the server sends beside the results, such as the output of `RAISE NOTICE`. */
export interface Notice {
  /** `NOTICE`, `WARNING`, `INFO`, `LOG` or `DEBUG`. */
  readonly severity: string
  readonly code: string
  readonly message: string
  readonly detail: string | null
  readonly hint: string | null
}

/** The outcome of one statement. */
export interface ResultSet {
  /** Empty when the statement returns no rows, as an `INSERT` without `RETURNING`. */
  readonly fields: readonly Field[]
  readonly rows: readonly Row[]
  /** The command tag, such as `SELECT 3` or `INSERT 0 1`; empty for an empty statement. */
  readonly command: string
  /** The count of rows returned or changed, or null when the command has none (`CREATE TABLE`). */
  readonly rowCount: number | null
  /** What the server said while the statement ran. */
  readonly notices: readonly Notice[]
}
