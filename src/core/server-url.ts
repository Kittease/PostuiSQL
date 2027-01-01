// Reads the URL of a server, in the form that every engine shares. What its options mean is left to the
// engine.
import { Secret } from "./secret.ts"

/** Connection parameters that cannot be used. The message never contains a password. */
export class ParamsError extends Error {
  override name = "ParamsError"
}

/** The parts of a URL. What it leaves out is undefined. */
export interface ServerUrl {
  readonly user: string | undefined
  readonly password: Secret | undefined
  readonly host: string | undefined
  readonly port: number | undefined
  readonly database: string | undefined
  /** What follows the question mark, for `readUrlOptions`. Empty without one. */
  readonly query: string
}

const percentHint =
  'In a user name or password, write "@" as %40, "/" as %2F, "?" as %3F and ":" as %3A.'

/**
 * Reads what follows `://`: `[user[:password]@][host][:port][/database][?options]`.
 *
 * @param example the port in the examples of the messages.
 */
export function readServerUrl(text: string, example: number): ServerUrl {
  const [beforeQuery, query = ""] = splitOnce(text, "?")
  const [authority, path = ""] = splitOnce(beforeQuery, "/")
  const separators = authority.split("@").length - 1

  // libpq would take the text after the first "@" as the host, and could show part of a password.
  if (separators > 1 || path.includes("@")) {
    throw new ParamsError(
      `The connection URL has an unexpected "@". ${percentHint} In a database name, write "@" as %40.`,
    )
  }

  const [credentials, address] = separators === 1 ? splitOnce(authority, "@") : ["", authority]
  const [rawUser, rawPassword = ""] = splitOnce(credentials, ":")
  const user = checked(decode(rawUser, "user name"), "The user name")
  const password = checked(decode(rawPassword, "password"), "The password")

  const { host: rawHost, port: rawPort } = splitAddress(address ?? "", example)
  const host = checked(decode(rawHost, "host"), "The connection URL")
  if (host?.includes(",") === true) {
    throw new ParamsError("The connection URL lists several hosts. Give only one.")
  }
  const port = rawPort === "" ? undefined : readPort(rawPort)
  if (rawPort !== "" && port === undefined) {
    throw new ParamsError(
      `The port in the connection URL must be a whole number from 1 to 65535. ${percentHint}`,
    )
  }
  const database = checked(decode(path, "database name"), "The database name")

  return {
    user,
    password: password === undefined ? undefined : new Secret(password),
    host,
    port,
    database,
    query,
  }
}

/**
 * Gives the options of a URL to `take`, in their order, as far as it does not throw. The value is null
 * for an option without one.
 */
export function readUrlOptions(
  { query }: ServerUrl,
  take: (name: string, value: string | null) => void,
): void {
  for (const part of query.split("&")) {
    if (part === "") {
      continue
    }
    const [name, value] = splitOnce(part, "=")
    if (value === undefined) {
      take(name, null)
    } else {
      const key = decode(name, "name of an option")
      take(key, decode(value, "value of an option"))
    }
  }
}

/** A port written as text, or undefined when it is not one. */
export function readPort(text: string): number | undefined {
  const port = /^\d{1,5}$/.test(text) ? Number(text) : 0
  return port >= 1 && port <= 65535 ? port : undefined
}

/** An empty text counts as missing. */
function checked(value: string, label: string): string | undefined {
  if (value.includes("\0")) {
    throw new ParamsError(`${label} contains a null character. Remove it.`)
  }
  return value === "" ? undefined : value
}

/** Separates `host:port`, where an IPv6 host is in brackets. */
function splitAddress(address: string, example: number): { host: string; port: string } {
  if (address.includes(",")) {
    throw new ParamsError("The connection URL lists several hosts. Give only one.")
  }
  if (!address.startsWith("[")) {
    const [host, port = ""] = splitOnce(address, ":")
    if (port.includes(":")) {
      throw new ParamsError(
        `The connection URL has too many colons in its address. Put an IPv6 address in brackets, such as [::1]:${example}.`,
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
