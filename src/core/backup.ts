import type { Connection, ConnectionTarget, RequestOptions } from "./connection.ts"

/**
 * What a backup holds: everything that the account can read (`complete`), or only the tables, their
 * rows and what PostuiSQL can read of them (`tables`). One never takes the place of the other.
 */
export type BackupKind = "complete" | "tables"

/** What the user asks to back up. */
export interface BackupRequest {
  readonly kind: BackupKind
  /** Only these schemas. Empty for all of them. */
  readonly schemas: readonly string[]
  /** The program to run, as the user gave it. Null to look for it. */
  readonly tool: string | null
}

/** A backup that can be made. It never holds the password. */
export interface BackupPlan {
  readonly target: ConnectionTarget
  readonly kind: BackupKind
  /** The program and its version, such as `pg_dump 18.6`. */
  readonly madeBy: string
  /** The whole path of the program. Null when PostuiSQL makes the backup itself. */
  readonly tool: string | null
  /** Empty for all of them. */
  readonly schemas: readonly string[]
  /** How the name of the file ends, such as `.dump`. */
  readonly extension: string
  /** What the user should know before, as sentences to show. Usually empty. */
  readonly warnings: readonly string[]
}

/** Options of `BackupService.write`. */
export interface BackupOptions {
  /** Aborting it stops the backup, which then rejects with an error that `isCancelled` accepts. */
  readonly signal?: AbortSignal | undefined
  /**
   * Receives how many bytes the file has, a few times a second. The last call, once the backup is
   * made, has its whole size. It must not throw.
   */
  readonly onProgress?: ((bytes: number) => void) | undefined
  /** Receives what the program said of a backup that it made all the same. It must not throw. */
  readonly onWarning?: ((message: string) => void) | undefined
}

/**
 * Saves a whole database in one file. It only reads the database.
 *
 * `EngineDriver.backups` is the one of an engine. `Services.backups` sends each call to the engine of
 * the target.
 */
export interface BackupService {
  /**
   * Finds what would make the backup. Rejects with a `RefusedError` when it must not or cannot be
   * made for this database, and with an `Error` when a program is missing, which says what to install.
   */
  prepare(
    connection: Connection,
    request: BackupRequest,
    options?: RequestOptions,
  ): Promise<BackupPlan>
  /**
   * Writes the file, whose folder is created when it is missing, and reads it again. When it rejects,
   * nothing is left at the path. Rejects when something is already there: it never replaces a file.
   *
   * @param password null to try without one. It is in no argument, message or error.
   * @param path a whole path.
   */
  write(
    plan: BackupPlan,
    password: string | null,
    path: string,
    options?: BackupOptions,
  ): Promise<void>
}
