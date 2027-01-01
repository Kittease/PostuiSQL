// What differs from one engine to another in a profile, a connection URL and a password.
import type { ConnectionTarget, SessionOptions, SslMode } from "./connection.ts"
import type { Secret } from "./secret.ts"
import type { EnginePasswordSource } from "./services.ts"

/**
 * What a profile can say about its server, as the form asks it. `sslMode` goes with the certificate
 * authorities, and `password` is never in a file.
 */
export type ProfileField = "host" | "port" | "database" | "user" | "password" | "sslMode"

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
  /** The names of the options of the URL that a profile cannot keep. */
  readonly left: readonly string[]
  /** What the user should know about the way it was given, as sentences. */
  readonly warnings: readonly string[]
}

/** How the servers of an engine are described: in a profile, in its form and in a URL. */
export interface ProfileRules {
  /** What a profile of this engine has, and the form asks. */
  readonly fields: readonly ProfileField[]
  /** The port of a profile that names none. Null for an engine without ports. */
  readonly defaultPort: number | null
  /** What its URLs start with, in lower case and without `://`. The first one is the usual one. */
  readonly urlSchemes: readonly string[]
  /**
   * Reads a URL to connect to it. What it leaves out comes from where the programs of this engine
   * look, except the password: `SecretService.find` looks for it, and tells where it was. Throws an
   * error whose message is a sentence without the password.
   *
   * @param system in place of the machine PostuiSQL runs on, for tests.
   */
  readonly readUrl: (url: string, system?: System) => UnsavedServer
  /**
   * Reads a URL to make a profile of it: what it leaves out has the default of the engine, and never
   * a value of this machine. Throws as `readUrl` does.
   *
   * @param user the name to use when the URL has none.
   */
  readonly readUrlFields: (url: string, user: string) => UrlFields
  /** Where a password was looked for in vain and how to give one, as sentences. */
  readonly passwordHelp: string
  /**
   * What a place where the driver found a password is called in a sentence, such as `PGPASSWORD`. It
   * is only asked about a source that `EngineDriver.findPassword` gave.
   */
  readonly passwordPlace: (source: EnginePasswordSource) => string
}
