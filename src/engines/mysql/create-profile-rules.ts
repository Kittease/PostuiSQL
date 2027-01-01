// How a server of MySQL or MariaDB is described in a profile, in its form and in a URL.
import { userInfo } from "node:os"
import { isSslMode, type SslMode, sslModes } from "../../core/connection.ts"
import { serverTarget } from "../../core/profile.ts"
import type { ProfileRules, System, UnsavedServer, UrlFields } from "../../core/profile-rules.ts"
import type { Secret } from "../../core/secret.ts"
import {
  ParamsError,
  readServerUrl,
  readUrlOptions,
  type ServerUrl,
} from "../../core/server-url.ts"

const defaultPort = 3306

/** The variable where the programs of both servers look for a password. */
export const passwordVariable = "MYSQL_PWD"

/** What MySQL and MariaDB call the modes, in their own programs and in the URLs of other clients. */
const otherModes: Readonly<Record<string, SslMode>> = {
  disabled: "disable",
  preferred: "prefer",
  required: "require",
  verify_ca: "verify-ca",
  verify_identity: "verify-full",
}

const supported: readonly string[] = [
  "sslmode",
  "sslrootcert",
  "connect_timeout",
  "socket",
  "allow_cleartext_password",
]

/**
 * What frameworks and hosting providers put in their URLs, and that does not change which server is
 * reached, as whom, nor how safely. It is ignored with a warning. Any other unknown option is an
 * error, so that a typo in `sslmode` cannot silently weaken a connection.
 */
const ignored: ReadonlySet<string> = new Set([
  "charset",
  "collation",
  "connection_limit",
  "encoding",
  "loc",
  "parseTime",
  "pool",
  "pool_timeout",
  "reconnect",
  "serverTimezone",
  "serverVersion",
  "socket_timeout",
  "statement_cache_size",
  "timezone",
])

/** What a URL says, before what it leaves out is chosen. */
interface ReadUrl {
  readonly url: ServerUrl
  readonly host: string
  readonly database: string
  readonly sslMode: SslMode
  readonly sslRootCert: string | null
  readonly allowCleartextPassword: boolean
  /** Seconds, or null when the URL does not say. */
  readonly connectTimeout: number | null
  readonly warnings: readonly string[]
}

function read(text: string, scheme: string): ReadUrl {
  const url = readServerUrl(text.trim().replace(/^[a-z]+:\/\//i, ""), defaultPort)
  let sslMode: SslMode | null = null
  let sslRootCert: string | null = null
  let allowCleartextPassword = false
  let connectTimeout: number | null = null
  let host = url.host ?? "localhost"
  const warnings: string[] = []
  readUrlOptions(url, (name, value) => {
    const label = `The connection option "${name}"`
    if (value === null) {
      // Not its text, which can be the end of a password.
      throw new ParamsError(
        'An option in the connection URL has no value. Write options as "name=value".',
      )
    }
    if (value.includes("\0")) {
      throw new ParamsError(`${label} contains a null character. Remove it.`)
    }
    switch (name) {
      case "sslmode":
      case "ssl-mode":
      case "ssl_mode":
        sslMode = modeOf(value, label)
        return
      case "sslaccept":
        // Of Prisma, which then checks the certificate with the authorities of the system.
        sslMode = value === "strict" ? "verify-full" : "require"
        return
      case "sslrootcert":
      case "ssl-ca":
      case "ssl_ca":
        sslRootCert = value === "" ? null : value
        return
      case "connect_timeout":
        if (!/^\d{1,9}$/.test(value)) {
          throw new ParamsError(`${label} must be a whole number of seconds.`)
        }
        connectTimeout = Number(value)
        return
      case "socket":
        if (!value.startsWith("/")) {
          throw new ParamsError(`${label} must be the whole path of a socket.`)
        }
        host = value
        return
      case "allow_cleartext_password":
        if (value !== "true" && value !== "false") {
          throw new ParamsError(`${label} must be true or false.`)
        }
        allowCleartextPassword = value === "true"
        return
      default:
        if (!ignored.has(name)) {
          throw new ParamsError(`${label} is not supported. Use one of ${supported.join(", ")}.`)
        }
        warnings.push(`${label} is not supported and was ignored.`)
    }
  })
  if (url.database === undefined) {
    throw new ParamsError(
      `The connection URL names no database. Add one at its end, as in ${scheme}://localhost/shop: the others of the server are listed too.`,
    )
  }
  const mode = checkedMode(sslMode, sslRootCert)
  return {
    url,
    host,
    database: url.database,
    sslMode: mode,
    sslRootCert,
    allowCleartextPassword,
    connectTimeout,
    warnings,
  }
}

function modeOf(value: string, label: string): SslMode {
  const mode = Object.hasOwn(otherModes, value.toLowerCase())
    ? otherModes[value.toLowerCase()]
    : value
  if (mode === undefined || !isSslMode(mode)) {
    throw new ParamsError(`${label} must be one of ${sslModes.join(", ")}.`)
  }
  return mode
}

/** The authorities of the system sign the certificate of anybody: they only go with a full check. */
function checkedMode(mode: SslMode | null, sslRootCert: string | null): SslMode {
  if (sslRootCert !== "system") {
    return mode ?? "prefer"
  }
  if (mode !== null && mode !== "verify-full") {
    throw new ParamsError(
      `sslrootcert=system needs sslmode=verify-full, not ${mode}. Change one of them.`,
    )
  }
  return "verify-full"
}

/** The name of the OS user, when the system knows it. */
function systemUser(): string | undefined {
  try {
    return userInfo().username
  } catch {
    // The user id has no name, which is common in containers.
    return undefined
  }
}

function passwordOf({ password }: ServerUrl): Secret | null {
  return password ?? null
}

/**
 * Creates the rules of one of the two engines.
 *
 * @param id that of the engine, which is also the scheme of its URLs.
 */
export function createProfileRules(id: string): ProfileRules {
  const readUrl = (text: string, system?: System): UnsavedServer => {
    const found = read(text, id)
    const { host, database, sslMode, sslRootCert, connectTimeout, warnings } = found
    const port = found.url.port ?? defaultPort
    // As the programs of both servers do.
    const user = found.url.user ?? (system === undefined ? systemUser() : system.userName)
    if (user === undefined || user === "") {
      throw new ParamsError("The user name is missing. Add it to the connection URL.")
    }
    const place = { host, port, database, user, sslMode, sslRootCert, readOnly: false }
    return {
      target: serverTarget(place, id, found.allowCleartextPassword, null, null),
      password: passwordOf(found.url),
      options: { timeoutMs: connectTimeout === null ? undefined : connectTimeout * 1000 },
      warnings,
    }
  }
  const readUrlFields = (text: string, userByDefault: string): UrlFields => {
    const found = read(text, id)
    return {
      host: found.host,
      port: found.url.port ?? defaultPort,
      database: found.database,
      user: found.url.user ?? userByDefault,
      password: passwordOf(found.url),
      sslMode: found.sslMode,
      sslRootCert: found.sslRootCert,
      allowCleartextPassword: found.allowCleartextPassword,
      left: found.connectTimeout === null ? [] : ["connect_timeout"],
      warnings: found.warnings,
    }
  }
  return {
    fields: [
      "host",
      "port",
      "database",
      "user",
      "password",
      "sslMode",
      "allowCleartextPassword",
      "ssh",
    ],
    defaultPort,
    urlSchemes: [id],
    files: null,
    readUrl: (url, system) => readUrl(url, system),
    readUrlFields,
    passwordHelp: `PostuiSQL looks in the system keychain, then in ${passwordVariable}. Set ${passwordVariable}, or save the password in the keychain: open the profile in PostuiSQL, which asks for it.`,
    passwordElsewhere: `You can use ${passwordVariable} instead.`,
    passwordPlace: () => passwordVariable,
  }
}
