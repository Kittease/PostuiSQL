// What differs from one engine to another in a profile, a connection URL and a password.
import type { ChannelBinding, ConnectionTarget, SessionOptions, SslMode } from "./connection.ts"
import type { Secret } from "./secret.ts"
import type { EnginePasswordSource } from "./services.ts"

/**
 * What a profile can say about its server, as the form asks it. `sslMode` goes with the certificate
 * authorities, and `password` is never in a file. `path` is for an engine whose databases are files:
 * it is then the `database` of the target. `allowCleartextPassword` is for an engine whose servers can
 * ask for the password itself, and `channelBinding` for one whose logins can be bound to the
 * certificate of the server. `ssh` is for one whose servers can be reached through an SSH server.
 */
export type ProfileField =
  | "host"
  | "port"
  | "database"
  | "user"
  | "password"
  | "sslMode"
  | "channelBinding"
  | "allowCleartextPassword"
  | "ssh"
  | "path"

/** The facts about the machine that a connection depends on, so that tests can replace them. */
export interface System {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  homeDirectory: string
  /** The name of the OS user, when the system knows it. */
  userName?: string | undefined
}

/** A server to connect to that is not a saved profile, as a URL describes it. */
export interface UnsavedServer {
  readonly target: ConnectionTarget
  /** The password that came with it, or null. */
  readonly password: Secret | null
  readonly options: SessionOptions
  /** What the user should know about the way it was given, as sentences. */
  readonly warnings: readonly string[]
}

/** What a URL fills the form of a profile with. */
export interface UrlFields {
  readonly host: string
  readonly port: number
  readonly database: string
  readonly user: string
  /** Null when the URL has none. */
  readonly password: Secret | null
  readonly sslMode: SslMode
  /** As the URL has it, also when it is a relative path. Null when it has none. */
  readonly sslRootCert: string | null
  /** Absent when the URL has none. */
  readonly channelBinding?: ChannelBinding | undefined
  /** As in `ConnectionTarget`. Absent when not. */
  readonly allowCleartextPassword?: boolean
  /** The names of the options of the URL that a profile cannot keep. */
  readonly left: readonly string[]
  /** What the user should know about the way it was given, as sentences. */
  readonly warnings: readonly string[]
}

/** How the databases of an engine are found when each of them is a file. */
export interface FileRules {
  /**
   * The whole path of a file, as a target has it. `~` at the start is the home directory.
   *
   * @param directory where a relative path starts, in place of the working directory.
   */
  readonly resolve: (path: string, directory?: string) => string
  /** Whether a whole path leads to a file that holds a database, or is empty. Never throws. */
  readonly isDatabase: (path: string) => boolean
  /** Whether a text that the user typed is surely meant as a file, by the end of its name. */
  readonly isNamedAsOne: (text: string) => boolean
}

/** How the servers of an engine are described: in a profile, in its form and in a URL. */
export interface ProfileRules {
  /** What a profile of this engine has, and the form asks. */
  readonly fields: readonly ProfileField[]
  /** The port of a profile that names none. Null for an engine without ports. */
  readonly defaultPort: number | null
  /**
   * What its URLs start with, in lower case and without `://`. The first one is the usual one. The
   * slashes can be left out for an engine that has `files`.
   */
  readonly urlSchemes: readonly string[]
  /** Null for an engine that has servers. Its profiles then have no `path`. */
  readonly files: FileRules | null
  /**
   * Reads a URL to connect to it. What it leaves out comes from where the programs of this engine
   * look, except the password: `SecretService.find` looks for it, and tells where it was. Throws an
   * error whose message is a sentence without the password.
   *
   * @param system in place of the machine PostuiSQL runs on, for tests.
   * @param directory where the relative path of a file starts, in place of the working directory.
   */
  readonly readUrl: (url: string, system?: System, directory?: string) => UnsavedServer
  /**
   * Reads a URL to make a profile of it: what it leaves out has the default of the engine, and never
   * a value of this machine. Throws as `readUrl` does.
   *
   * @param user the name to use when the URL has none.
   */
  readonly readUrlFields: (url: string, user: string) => UrlFields
  /** Where a password was looked for in vain and how to give one, as sentences. */
  readonly passwordHelp: string
  /** Where to put a password on a computer without a usable keychain, as a sentence. */
  readonly passwordElsewhere: string
  /**
   * What a place where the driver found a password is called in a sentence, such as `PGPASSWORD`. It
   * is only asked about a source that `EngineDriver.findPassword` gave.
   */
  readonly passwordPlace: (source: EnginePasswordSource) => string
}
