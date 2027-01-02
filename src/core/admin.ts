// What an engine tells about a whole server: how much room things take, who may do what, and who is
// connected.
import type { SessionRules } from "./sessions.ts"

/**
 * A query that the interface writes in the SQL panel, as if the user had typed it. Columns that mean
 * the same have the same names in every engine.
 */
export interface AdminQuery {
  /**
   * One statement that only reads, laid out to be read, without the semicolon that ends it. It can
   * start with a `-- @chart` line. Null when the engine has nothing of the kind.
   */
  readonly sql: string | null
  /** The sentence to show when `sql` is null. Empty otherwise. */
  readonly missing: string
}

/** How much room things take, the largest first. */
export interface SizeQueries {
  /**
   * `schema`, `name`, `total_mb`, `data_bytes`, `index_bytes`, `total_bytes`, and `estimated_rows`
   * when the engine keeps an estimate.
   */
  readonly tables: AdminQuery
  /** `schema`, `name`, `table`, `total_mb` and `total_bytes`. */
  readonly indexes: AdminQuery
  /** `name`, `total_mb`, `total_bytes`, and what only this engine knows. */
  readonly databases: AdminQuery
}

/** What the admin screens ask an engine. See "Admin screens" in `docs/spec.md`. */
export interface AdminRules {
  readonly sizes: SizeQueries
  /** The roles or the accounts, as `name`, and what they may do on the whole server. */
  readonly roles: AdminQuery
  /**
   * What was given to whom, a row for each privilege: `grantee`, `kind`, `schema`, `name`, `column`,
   * `privilege` and `grantable`. `kind` is what `name` is, such as `table`. It is `column` for what
   * was given on a column, whose table is in `name`.
   */
  readonly grants: AdminQuery
  /** Who is connected and what they run. Null when the engine cannot tell. */
  readonly sessions: SessionRules | null
  /** The sentence to show when `sessions` is null. Empty otherwise. */
  readonly withoutSessions: string
}
