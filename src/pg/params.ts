import { homedir, userInfo } from "node:os"
import {
  type ChannelBinding,
  type ConnectionTarget,
  channelBindings,
  isChannelBinding,
  isSslMode,
  ParamsError,
  readPort,
  readServerUrl,
  readUrlOptions,
  Secret,
  type System,
  sslModes,
} from "../core/index.ts"

export { ParamsError, type System }

/** The parts of a `ConnectionTarget` that a source may leave out. */
type PartialTarget = {
  -readonly [Key in keyof ConnectionTarget]?: ConnectionTarget[Key] | undefined
}

/**
 * What one source (a URL, a profile, the environment) says about a connection. A saved `Profile`
 * can be used as it is: a null `sslRootCert` counts as missing, unlike `system`.
 */
export interface ConnectionOptions extends PartialTarget {
  password?: Secret | undefined
  applicationName?: string | undefined
  /** Seconds to wait for the server. 0 means no limit. */
  connectTimeout?: number | undefined
  /** Command-line options for the server session, such as `-c search_path=sales`. */
  options?: string | undefined
}

/**
 * Everything needed to open a connection. It is a `ConnectionTarget`, and is as safe to print:
 * the password is a `Secret`.
 */
export interface ConnectionParams extends ConnectionTarget {
  /** `undefined` when nobody chose, which means `prefer`. */
  readonly channelBinding: ChannelBinding | undefined
  readonly password: Secret | undefined
  readonly applicationName: string
  /** Seconds to wait for the server. 0 means no limit, `undefined` that nobody chose. */
  readonly connectTimeout: number | undefined
  /** Command-line options for the server session, such as `-c search_path=sales`. */
  readonly options: string | undefined
}

/** The options read from a connection string, and what the user should know about them. */
export interface ParsedConnectionString {
  options: ConnectionOptions
  warnings: string[]
}

/** The machine PostuiSQL is running on. */
export function currentSystem(): System {
  let userName: string | undefined
  try {
    userName = userInfo().username
  } catch {
    // The user id has no name, which is common in containers.
  }
  return { platform: process.platform, env: process.env, homeDirectory: homedir(), userName }
}

/** Reads a `postgres://` or `postgresql://` URL, or a string such as `host=db dbname=shop`. */
export function parseConnectionString(text: string): ParsedConnectionString {
  const scheme = /^\s*([a-z][a-z0-9+.-]*):\/\//i.exec(text)
  if (!scheme) {
    return parseKeywords(text)
  }
  if (!/^postgres(ql)?$/i.test(scheme[1] ?? "")) {
    throw new ParamsError("A connection URL must start with postgres:// or postgresql://.")
  }
  return parseUrl(text.slice(scheme[0].length).trimEnd())
}

/**
 * Merges what is known about a connection: explicit options first, then the profile, the `PG*`
 * variables and the defaults. A missing password is not an error: see `readPgpass`.
 */
export function resolveParams(
  sources: { explicit?: ConnectionOptions; profile?: ConnectionOptions },
  system: System = currentSystem(),
): ConnectionParams {
  const merged = merge(sources.explicit ?? {}, sources.profile ?? {})
  for (const [variable, keyword] of environmentVariables) {
    const value = system.env[variable]
    if (value && merged[fields[keyword]] === undefined) {
      assign(merged, keyword, value, variable)
    }
  }

  const user = merged.user ?? system.userName
  if (!user) {
    throw new ParamsError("The user name is missing. Add it to the connection or set PGUSER.")
  }
  const systemAuthorities = merged.sslRootCert === "system"
  if (systemAuthorities && merged.sslMode !== undefined && merged.sslMode !== "verify-full") {
    throw new ParamsError(
      `sslrootcert=system needs sslmode=verify-full, not ${merged.sslMode}. Change one of them.`,
    )
  }
  return {
    host: merged.host ?? "localhost",
    port: merged.port ?? 5432,
    database: merged.database ?? user,
    user,
    password: merged.password,
    sslMode: merged.sslMode ?? (systemAuthorities ? "verify-full" : "prefer"),
    sslRootCert: merged.sslRootCert ?? null,
    readOnly: merged.readOnly ?? false,
    channelBinding: merged.channelBinding,
    applicationName: merged.applicationName ?? "postuisql",
    connectTimeout: merged.connectTimeout,
    options: merged.options,
  }
}

/** The libpq keywords PostuiSQL understands and the field each one fills. */
const fields = {
  host: "host",
  port: "port",
  dbname: "database",
  user: "user",
  password: "password",
  sslmode: "sslMode",
  sslrootcert: "sslRootCert",
  channel_binding: "channelBinding",
  application_name: "applicationName",
  connect_timeout: "connectTimeout",
  options: "options",
} as const satisfies Record<string, keyof ConnectionOptions>

type Keyword = keyof typeof fields

const environmentVariables: [variable: string, keyword: Keyword][] = [
  ["PGHOST", "host"],
  ["PGPORT", "port"],
  ["PGDATABASE", "dbname"],
  ["PGUSER", "user"],
  ["PGPASSWORD", "password"],
  ["PGSSLMODE", "sslmode"],
  ["PGSSLROOTCERT", "sslrootcert"],
  ["PGCHANNELBINDING", "channel_binding"],
  ["PGAPPNAME", "application_name"],
  ["PGCONNECT_TIMEOUT", "connect_timeout"],
  ["PGOPTIONS", "options"],
]

/**
 * Keywords that hosting providers and Prisma put in their URLs and that do not change which server is
 * reached or as whom. They are ignored with a warning; any other unknown keyword is an error, so
 * that a typo in `sslmode` cannot silently weaken a connection.
 */
const ignoredKeywords = new Set([
  "client_encoding",
  "connection_limit",
  "fallback_application_name",
  "gssencmode",
  "keepalives",
  "keepalives_count",
  "keepalives_idle",
  "keepalives_interval",
  "load_balance_hosts",
  "pgbouncer",
  "pool_timeout",
  "schema",
  "socket_timeout",
  "sslcompression",
  "sslnegotiation",
  "sslsni",
  "statement_cache_size",
  "target_session_attrs",
  "tcp_user_timeout",
])

function isKeyword(name: string): name is Keyword {
  return Object.hasOwn(fields, name)
}

/**
 * Takes each option from the first source that has it. An empty text counts as missing. The
 * exception is `readOnly`: one source asking for it is enough.
 */
function merge(first: ConnectionOptions, second: ConnectionOptions): ConnectionOptions {
  return {
    host: first.host || second.host || undefined,
    port: first.port ?? second.port,
    database: first.database || second.database || undefined,
    user: first.user || second.user || undefined,
    password: first.password ?? second.password,
    sslMode: first.sslMode ?? second.sslMode,
    sslRootCert: first.sslRootCert || second.sslRootCert || undefined,
    readOnly: first.readOnly || second.readOnly,
    channelBinding: first.channelBinding ?? second.channelBinding,
    applicationName: first.applicationName || second.applicationName || undefined,
    connectTimeout: first.connectTimeout ?? second.connectTimeout,
    options: first.options || second.options || undefined,
  }
}

/** Checks one value written as text and stores it. `label` names the value in errors. */
function assign(options: ConnectionOptions, keyword: Keyword, value: string, label: string): void {
  if (value.includes("\0")) {
    throw new ParamsError(`${label} contains a null character. Remove it.`)
  }
  if (value === "") {
    return
  }
  switch (keyword) {
    case "host":
      if (value.includes(",")) {
        throw new ParamsError(`${label} lists several hosts. Give only one.`)
      }
      options.host = value
      return
    case "port": {
      const port = readPort(value)
      if (port === undefined) {
        throw new ParamsError(`${label} must be a whole number from 1 to 65535.`)
      }
      options.port = port
      return
    }
    case "password":
      options.password = new Secret(value)
      return
    case "sslmode":
      if (!isSslMode(value)) {
        throw new ParamsError(`${label} must be one of ${sslModes.join(", ")}, not "${value}".`)
      }
      options.sslMode = value
      return
    case "channel_binding":
      if (!isChannelBinding(value)) {
        throw new ParamsError(
          `${label} must be one of ${channelBindings.join(", ")}, not "${value}".`,
        )
      }
      options.channelBinding = value
      return
    case "connect_timeout":
      if (!/^-?\d{1,9}$/.test(value)) {
        throw new ParamsError(`${label} must be a whole number of seconds.`)
      }
      options.connectTimeout = Math.max(0, Number(value))
      return
    case "sslrootcert":
      options.sslRootCert = value
      return
    default:
      // scriptc only accepts a computed name when all its fields have the same type.
      options[fields[keyword]] = value
  }
}

/**
 * Stores options by name. `passwordHint` replaces the name in errors once a password was read:
 * the text after a badly written password may be the rest of that password.
 */
class OptionReader {
  // Listing every option up front gives them the same order in the native build and in Node.
  readonly result: ParsedConnectionString = { options: merge({}, {}), warnings: [] }
  readonly #passwordHint: string
  #passwordRead = false

  constructor(passwordHint: string) {
    this.#passwordHint = passwordHint
  }

  add(name: string, value: string): void {
    if (isKeyword(name)) {
      assign(this.result.options, name, value, `The connection option "${name}"`)
      this.#passwordRead ||= name === "password"
    } else if (ignoredKeywords.has(name)) {
      this.result.warnings.push(`The connection option "${name}" is not supported and was ignored.`)
    } else {
      const supported = Object.keys(fields).join(", ")
      this.fail(`The connection option "${name}" is not supported. Use one of ${supported}.`)
    }
  }

  fail(message: string): never {
    throw new ParamsError(
      this.#passwordRead
        ? `The text after the password is not a valid option. ${this.#passwordHint}`
        : message,
    )
  }
}

/** Reads what follows `postgres://`: `[user[:password]@][host][:port][/database][?options]`. */
function parseUrl(text: string): ParsedConnectionString {
  const reader: OptionReader = new OptionReader('If the password contains "&", write it as %26.')
  const { options } = reader.result
  const url = readServerUrl(text, 5432)
  options.user = url.user
  options.password = url.password
  options.host = url.host
  options.port = url.port
  options.database = url.database
  readUrlOptions(url, (name, value) => {
    if (value === null) {
      reader.fail('An option in the connection URL has no value. Write options as "name=value".')
    }
    if (name === "ssl" && value === "true") {
      reader.add("sslmode", "require")
    } else {
      reader.add(name, value)
    }
  })
  return reader.result
}

/** Reads `name=value` pairs separated by spaces, with the quoting rules of libpq. */
function parseKeywords(text: string): ParsedConnectionString {
  const reader: OptionReader = new OptionReader(
    "If the password contains spaces, put it in single quotes.",
  )
  let at = 0
  const skipSpaces = () => {
    while (/\s/.test(text.charAt(at))) {
      at++
    }
  }
  for (skipSpaces(); at < text.length; skipSpaces()) {
    const start = at
    while (at < text.length && !/[\s=]/.test(text.charAt(at))) {
      at++
    }
    const name = text.slice(start, at)
    skipSpaces()
    if (name === "" || text.charAt(at) !== "=") {
      reader.fail(
        `The connection string needs a "name=value" pair at character ${start + 1}. Write it like host=localhost dbname=shop, or as a postgres:// URL.`,
      )
    }
    at++
    skipSpaces()

    const quoteStart = at
    const quoted = text.charAt(at) === "'"
    if (quoted) {
      at++
    }
    let value = ""
    while (at < text.length && !(quoted ? text.charAt(at) === "'" : /\s/.test(text.charAt(at)))) {
      if (text.charAt(at) === "\\") {
        at++
      }
      value += text.charAt(at)
      at++
    }
    if (quoted) {
      if (at >= text.length) {
        throw new ParamsError(
          `The quote opened at character ${quoteStart + 1} of the connection string is never closed. Write a quote inside a value as \\'.`,
        )
      }
      at++
    }
    reader.add(name, value)
  }
  return reader.result
}
