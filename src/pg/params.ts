import { homedir, userInfo } from "node:os"
import { type ConnectionTarget, isSslMode, sslModes } from "../core/index.ts"
import { Secret } from "./secret.ts"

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
  readonly password: Secret | undefined
  readonly applicationName: string
  /** Seconds to wait for the server. 0 means no limit, `undefined` that nobody chose. */
  readonly connectTimeout: number | undefined
  /** Command-line options for the server session, such as `-c search_path=sales`. */
  readonly options: string | undefined
}

/** The facts about the machine that parameters depend on, so that tests can replace them. */
export interface System {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  homeDirectory: string
  /** The name of the OS user, when the system knows it. */
  userName?: string | undefined
}

/** Connection parameters that cannot be used. The message never contains a password. */
export class ParamsError extends Error {
  override name = "ParamsError"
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
  "channel_binding",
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
      const port = parsePort(value)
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

function parsePort(text: string): number | undefined {
  const port = /^\d{1,5}$/.test(text) ? Number(text) : 0
  return port >= 1 && port <= 65535 ? port : undefined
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
  const [beforeQuery, query] = splitOnce(text, "?")
  const [authority, path = ""] = splitOnce(beforeQuery, "/")
  const separators = authority.split("@").length - 1

  // libpq would take the text after the first "@" as the host, and could show part of a password.
  if (separators > 1 || path.includes("@")) {
    throw new ParamsError(
      `The connection URL has an unexpected "@". ${percentHint} In a database name, write "@" as %40.`,
    )
  }

  const [credentials, address] = separators === 1 ? splitOnce(authority, "@") : ["", authority]
  const [user, password = ""] = splitOnce(credentials, ":")
  assign(options, "user", decode(user, "user name"), "The user name")
  assign(options, "password", decode(password, "password"), "The password")

  const { host, port } = splitAddress(address ?? "")
  assign(options, "host", decode(host, "host"), "The connection URL")
  if (port) {
    options.port = parsePort(port)
    if (options.port === undefined) {
      throw new ParamsError(
        `The port in the connection URL must be a whole number from 1 to 65535. ${percentHint}`,
      )
    }
  }
  assign(options, "dbname", decode(path, "database name"), "The database name")

  for (const part of (query ?? "").split("&")) {
    if (part === "") {
      continue
    }
    const [name, value] = splitOnce(part, "=")
    if (value === undefined) {
      reader.fail('An option in the connection URL has no value. Write options as "name=value".')
    }
    const keyword = decode(name, "name of an option")
    const decoded = decode(value, "value of an option")
    if (keyword === "ssl" && decoded === "true") {
      reader.add("sslmode", "require")
    } else {
      reader.add(keyword, decoded)
    }
  }
  return reader.result
}

const percentHint =
  'In a user name or password, write "@" as %40, "/" as %2F, "?" as %3F and ":" as %3A.'

/** Separates `host:port`, where an IPv6 host is in brackets. */
function splitAddress(address: string): { host: string; port: string } {
  if (address.includes(",")) {
    throw new ParamsError("The connection URL lists several hosts. Give only one.")
  }
  if (!address.startsWith("[")) {
    const [host, port = ""] = splitOnce(address, ":")
    if (port.includes(":")) {
      throw new ParamsError(
        "The connection URL has too many colons in its address. Put an IPv6 address in brackets, such as [::1]:5432.",
      )
    }
    return { host, port }
  }
  const end = address.indexOf("]")
  if (end === -1) {
    throw new ParamsError('The IPv6 address in the connection URL has no closing "]".')
  }
  if (end === 1) {
    throw new ParamsError(
      "The brackets in the connection URL are empty. Put an IPv6 address there.",
    )
  }
  const rest = address.slice(end + 1)
  if (rest !== "" && !rest.startsWith(":")) {
    throw new ParamsError('Only ":" and a port, "/" or "?" may follow "]" in the connection URL.')
  }
  return { host: address.slice(1, end), port: rest.slice(1) }
}

function splitOnce(text: string, separator: string): [string, string | undefined] {
  const at = text.indexOf(separator)
  return at === -1 ? [text, undefined] : [text.slice(0, at), text.slice(at + separator.length)]
}

function decode(text: string, what: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    throw new ParamsError(
      `The ${what} in the connection URL has an invalid percent-encoding. Write "%" itself as %25.`,
    )
  }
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
