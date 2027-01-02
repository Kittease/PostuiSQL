import type { BackupService } from "./backup.ts"
import type { CatalogSnapshot, RelationDetail, RelationRef } from "./catalog.ts"
import type { ApplyOptions, ApplyResult, Change } from "./change.ts"
import type { Connection, ConnectionTarget, Route, SessionOptions } from "./connection.ts"
import type { DataSource, OpenOptions } from "./datasource.ts"
import type { ConnectionError } from "./errors.ts"
import type { ImportOptions, ImportResult, RowImport } from "./import.ts"
import type { Profile } from "./profile.ts"
import type { Report } from "./report.ts"
import type { Value } from "./result.ts"
import type { ScopedRef } from "./scope.ts"
import type { Settings } from "./settings.ts"
import type { Snippet } from "./snippet.ts"
import type { StructureOptions, StructurePlan, StructureResult } from "./structure.ts"

/** Opens sessions. */
export interface SessionService {
  /**
   * Opens a session. Rejects with a `ConnectionError` when the server cannot be reached and with
   * a `ServerError` when it refuses the login (`wrong-password` for a wrong password).
   *
   * @param password null to try without one.
   */
  connect(
    target: ConnectionTarget,
    password: string | null,
    options?: SessionOptions,
  ): Promise<Connection>
}

/** How to open a tunnel. */
export interface TunnelOptions {
  /** Whether `ssh` can ask its questions in the terminal, which must be lent to it. No by default. */
  readonly asks?: boolean
  readonly signal?: AbortSignal | undefined
}

/** A tunnel that someone uses. It stays until `close`, or until `ssh` ends by itself. */
export interface HeldTunnel extends Route {
  /**
   * The port of 127.0.0.1 that leads to the database now. Ask it before each connection: when the
   * tunnel has ended, it is opened again, on another port and without a question. Rejects with the
   * reason of `ssh`, or as cancelled when `signal` aborts first.
   */
  port(signal?: AbortSignal): Promise<number>
  /**
   * Why the SSH server refused the last connection to the database, or null when `ssh` says nothing of
   * it in half a second.
   */
  refusal(): Promise<ConnectionError | null>
  /** Gives the tunnel back. Resolves when `ssh` is gone, or at once when another one uses it. */
  close(): Promise<void>
}

/**
 * Opens connections. `connect` opens the tunnel of a target that has an SSH server by itself, without a
 * question, and the connection gives it back when it closes.
 */
export interface ConnectionService extends SessionService {
  /**
   * Opens the tunnel that leads to a target, and holds it until `close`: the connections opened meanwhile
   * share it, so `ssh` asks nothing again. Another program that we run can also use its port. Null for a
   * target without an SSH server.
   *
   * Rejects with a `ConnectionError`, whose problem is `ssh-login` or `ssh-host-key` when `ssh` needs an
   * answer and `asks` is not true, or as cancelled when the signal is aborted.
   */
  openTunnel(target: ConnectionTarget, options?: TunnelOptions): Promise<HeldTunnel | null>
}

/** Describes the content of the database a connection is on. */
export interface CatalogService {
  /** The names of the databases of the server that accept connections. */
  databases(connection: Connection): Promise<readonly string[]>
  /** Schemas of the system included. Read once, then kept until `refresh`. */
  snapshot(connection: Connection): Promise<CatalogSnapshot>
  /** Reads everything again. */
  refresh(connection: Connection): Promise<CatalogSnapshot>
  /** Read once for each relation, then kept until `refresh`. */
  detail(connection: Connection, relation: RelationRef): Promise<RelationDetail>
  /** The SQL that creates a relation, with its indexes and triggers. */
  ddl(connection: Connection, relation: RelationRef): Promise<string>
}

/** Reads and writes rows. */
export interface DataService {
  /**
   * Runs one statement, or its first window when it can be read in windows. Rejects when the
   * statement fails.
   *
   * @param params the values of `$1`, `$2`...
   */
  open(
    connection: Connection,
    sql: string,
    params?: readonly Value[],
    options?: OpenOptions,
  ): Promise<DataSource>
  /**
   * Writes every change in one transaction, or none. A change that fails is reported in the
   * result. Rejects with a `RefusedError` on a read-only connection, and when a transaction is
   * already open in the session. Rejects as cancelled when the signal is aborted, and nothing is
   * then written; once `COMMIT` is sent, aborting has no effect.
   *
   * @param options `timeoutMs` limits each statement, not the whole.
   */
  apply(
    connection: Connection,
    changes: readonly Change[],
    options?: ApplyOptions,
  ): Promise<ApplyResult>
  /**
   * Adds rows to a table in one transaction, without the change queue. A row that is refused is
   * named in the result, and nothing is written. Rejects with a `RefusedError` on a read-only
   * connection, and when it is cancelled.
   *
   * An engine that can send the rows of a source as they are read does not keep them in memory, and
   * the others read all of them first. It can read them several times. Rejects with the error of the
   * source when it fails, and nothing is written.
   *
   * In a table that cannot undo a change (`Relation.withoutRollback`), the rows before the one that
   * is refused stay: `ImportFailure.written` counts them, also when the import is cancelled.
   */
  importRows(
    connection: Connection,
    rows: RowImport,
    options?: ImportOptions,
  ): Promise<ImportResult>
  /**
   * Changes a table with the plan that `Engine.structure` made. What the server refuses is in the
   * result, with what stays. The settings of the session are put back in every case.
   *
   * Rejects with a `RefusedError` on a read-only connection, and when a transaction is already open in
   * the session. Rejects as cancelled when the signal is aborted and nothing was changed. When the
   * connection is lost, the `ConnectionError` says whether the table may have been changed: read the
   * catalog again.
   */
  changeStructure(
    connection: Connection,
    plan: StructurePlan,
    options?: StructureOptions,
  ): Promise<StructureResult>
}

/** Something wrong in a file that did not prevent reading the rest. */
export interface ConfigProblem {
  readonly file: string
  /** From 1, or null when the problem has no single place. */
  readonly line: number | null
  /** The key at fault, such as `profiles.shop.port`, or null. */
  readonly key: string | null
  /** A sentence for the user. */
  readonly message: string
}

/** What was read from the files of both scopes. */
export interface Loaded<T> {
  readonly value: T
  readonly problems: readonly ConfigProblem[]
}

/** Items saved in files, in either scope. */
export interface ScopedStore<T extends ScopedRef> {
  /** Both copies are listed when a name is in both scopes: `findByName` picks the one to use. */
  list(): Promise<Loaded<readonly T[]>>
  /** Creates the item, or replaces the one with the same scope and name. */
  save(item: T): Promise<void>
  /** Rejects when the item does not exist or when the new name is taken in its scope. */
  rename(item: ScopedRef, name: string): Promise<void>
  /** Does nothing when the item does not exist. */
  remove(item: ScopedRef): Promise<void>
}

/** The saved profiles. */
export interface SavedProfiles extends ScopedStore<Profile> {
  /**
   * Adds a profile. Rejects when its name is taken in its scope, also by a profile that `list`
   * leaves out because of a mistake.
   */
  create(profile: Profile): Promise<void>
}

/** The folders PostuiSQL uses, as absolute paths. They may not exist yet. */
export interface ConfigDirectories {
  /** The user scope, `~/.postuisql`. */
  readonly user: string
  /** The repository scope, or null in the home directory, which only has a user scope. */
  readonly repo: string | null
  /** History and last session. Always in the user scope. */
  readonly state: string
}

/** Everything read from and written to `.postuisql/`. */
export interface ConfigService {
  readonly directories: ConfigDirectories
  readonly profiles: SavedProfiles
  readonly snippets: ScopedStore<Snippet>
  readonly reports: ScopedStore<Report>
  /** The settings of both scopes over the defaults. Never rejects because of their content. */
  settings(): Promise<Loaded<Settings>>
}

/** Whether passwords can be saved on this computer. */
export type SecretStatus =
  | { readonly available: true }
  | {
      readonly available: false
      /** A sentence for the user. */
      readonly reason: string
    }

/** A password found without asking the user. Never log, print or save it. */
export interface FoundPassword {
  readonly password: string
  readonly source: "keychain" | EnginePasswordSource
}

/** Where a driver can find a password. Its engine says what each place is called. */
export type EnginePasswordSource = "environment" | "pgpass"

/**
 * Passwords of saved profiles, kept in the keychain of the system. It serves every engine: `engine`,
 * absent for PostgreSQL as in a target, only tells where else a password can be when it fails.
 */
export interface SecretService {
  status(engine?: string): Promise<SecretStatus>
  /** Null when the profile has no saved password. */
  get(profile: ScopedRef, engine?: string): Promise<string | null>
  set(profile: ScopedRef, password: string, engine?: string): Promise<void>
  /** Does nothing when there is no saved password. */
  remove(profile: ScopedRef, engine?: string): Promise<void>
  /**
   * Looks for a password in the keychain, then where the programs of the engine of the target do:
   * for PostgreSQL, in `PGPASSWORD`, then in the pgpass file. Null means the user has to be asked.
   *
   * @param profile null for a connection that is not saved, which skips the keychain.
   */
  find(target: ConnectionTarget, profile: ScopedRef | null): Promise<FoundPassword | null>
}

/** The clipboard of the system. */
export interface Clipboard {
  write(text: string): Promise<void>
  /**
   * The text it holds, or an empty one. A text that is still being copied, or that could not be, is
   * given too. Throws an error that says what to do when it cannot be read.
   *
   * It waits for the answer: the keys typed after the one that pastes are for the text with it.
   */
  read(): string
}

/** What became of a text given to the external editor. */
export type EditedText =
  | { readonly saved: true; readonly text: string }
  | {
      /** The editor could not be opened, or ended with an error: the text must not change. */
      readonly saved: false
      /** A sentence for the user. */
      readonly reason: string
    }

/** What a text given to the external editor is written in. */
export type TextLanguage = "sql" | "json" | "text"

/** The text editor of the user, another program that takes the terminal. */
export interface ExternalEditor {
  /**
   * Opens `text` in the editor and waits until it is closed. The interface must have given the
   * terminal back before. Rejects when the text cannot be handed over, such as on a full disk.
   *
   * @param command the command line of the editor, or null to follow `$VISUAL` and `$EDITOR`.
   * @param language what the text is, so that the editor colours it: SQL unless given.
   */
  edit(text: string, command: string | null, language?: TextLanguage): Promise<EditedText>
}

/** Time, so that tests decide how fast it passes. */
export interface Clock {
  /** Milliseconds since 1970. */
  now(): number
  /** Calls back once after a delay, unless the returned function is called before. */
  after(delayMs: number, callback: () => void): () => void
}

/** An entry of a folder. */
export interface FileEntry {
  readonly name: string
  readonly kind: "file" | "directory"
}

/** Options of a file being written. */
export interface WriteOptions {
  /** Only lets the current user read the file. */
  readonly private?: boolean
}

/**
 * A file that is being read in parts, from its start. A part is read at once: whoever reads many of
 * them lets the program do something else with `nextTurn`.
 */
export interface FileReader {
  /** The next part, or null after the last one. Throws when it is not UTF-8 text. */
  read(): string | null
  /** Ends the reading, after which there is no part left. Safe to call twice. */
  close(): void
}

/** A file that is being written in parts. Nobody sees it at its path before `finish`. */
export interface FileWriter {
  /** Adds to the end. */
  write(text: string): Promise<void>
  /** Puts the file at its path in one step, in place of the one that is there. */
  finish(): Promise<void>
  /** Drops what was written: what is at the path stays as it is. Does nothing after `finish`. */
  discard(): Promise<void>
}

/**
 * Files chosen by the user, and the state of the app. Paths are absolute, or start from the home
 * directory with `~`. A call that fails rejects with a sentence that names the file.
 */
export interface FileService {
  /** Null when the file does not exist. Rejects when it is not UTF-8 text. */
  readText(path: string): Promise<string | null>
  /**
   * Opens a file that is too long to be in memory at once, or gives null when it does not exist.
   * Unlike the others, this call does not wait: it throws when it fails. Call `close` in the end, also
   * when `read` fails.
   */
  openReader(path: string): FileReader | null
  /** Replaces the file in one step and creates the folders it needs. */
  writeText(path: string, text: string, options?: WriteOptions): Promise<void>
  /** Adds to the end of the file, creating it and its folders when needed. */
  appendText(path: string, text: string, options?: WriteOptions): Promise<void>
  /**
   * Replaces the text of a file, in one step, with what `change` makes of it. Nothing that
   * `appendText` adds meanwhile is lost, also from another PostuiSQL. Does nothing when the file does
   * not exist.
   *
   * @param change gives the new text, or null to leave the file as it is.
   */
  changeText(
    path: string,
    change: (text: string) => string | null,
    options?: WriteOptions,
  ): Promise<void>
  /**
   * Starts a file that is too long to be in memory at once, and creates the folders it needs. Call
   * `finish` or `discard` in the end, also when `write` fails.
   */
  openWriter(path: string, options?: WriteOptions): Promise<FileWriter>
  /** What is at a path, through symbolic links, or null when there is nothing. */
  kindOf(path: string): Promise<FileEntry["kind"] | null>
  /** Sorted by name, hidden files included. Empty when the folder does not exist. */
  list(path: string): Promise<readonly FileEntry[]>
  /** Does nothing when the file does not exist. Rejects for a folder. */
  remove(path: string): Promise<void>
}

/** The part of `FileService` that only reads files chosen by the user. */
export type TextFiles = Pick<FileService, "readText">

/**
 * The only way for the UI and the CLI to reach the server, the disk and the system. Pure
 * functions, such as the SQL tokenizer, are imported directly.
 */
export interface Services {
  readonly connections: ConnectionService
  readonly catalog: CatalogService
  readonly data: DataService
  readonly backups: BackupService
  readonly config: ConfigService
  readonly secrets: SecretService
  readonly clipboard: Clipboard
  readonly externalEditor: ExternalEditor
  readonly clock: Clock
  readonly files: FileService
}
