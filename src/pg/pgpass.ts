import { readFileSync, statSync } from "node:fs"
import { posix, win32 } from "node:path"
import type { ConnectionTarget } from "../core/index.ts"
import { Secret } from "../core/index.ts"
import { currentSystem, type System } from "./params.ts"

/** The parts of a connection that a pgpass line is compared with, and the SSH server that leads to it. */
export type PgpassTarget = Pick<ConnectionTarget, "host" | "port" | "database" | "user" | "ssh">

/** The names and the addresses that a machine has for itself. */
const loopback =
  /^(?:(?:.+\.)?localhost\.?|localhost\..+|ip6-(?:localhost|loopback)|(?:::ffff:)?127\.[\d.]+|[0:]+:0*1)$/i

/** What the password file gave: a password, a warning to show, or neither. */
export interface PgpassResult {
  password?: Secret
  warning?: string
}

/** Where the password file is: `PGPASSFILE`, or the default place of the operating system. */
export function pgpassPath(system: System = currentSystem()): string {
  const { env, homeDirectory, platform } = system
  if (env.PGPASSFILE) {
    return env.PGPASSFILE
  }
  if (platform === "win32") {
    const appData = env.APPDATA || win32.join(homeDirectory, "AppData", "Roaming")
    return win32.join(appData, "postgresql", "pgpass.conf")
  }
  return posix.join(homeDirectory, ".pgpass")
}

/**
 * Finds the password of the first line of a pgpass file that matches, as libpq does. An empty
 * password counts as no password.
 *
 * Behind an SSH server, `localhost` is that server, and a line for `localhost` has the password of a
 * server of this machine: only a line for any host can then match.
 */
export function matchPgpass(content: string, target: PgpassTarget): Secret | undefined {
  const host = defaultSocketDirectories.includes(target.host) ? "localhost" : target.host
  const isElsewhere = target.ssh !== undefined && loopback.test(host)
  const wanted = [host, String(target.port), target.database, target.user]
  for (const line of content.split(/\r?\n/)) {
    if (line === "" || line.startsWith("#") || (isElsewhere && !line.startsWith("*:"))) {
      continue
    }
    let rest: string | undefined = line
    for (const value of wanted) {
      rest = rest === undefined ? undefined : afterField(rest, value)
    }
    if (rest !== undefined) {
      const password = readPassword(rest)
      return password === "" ? undefined : new Secret(password)
    }
  }
  return undefined
}

/** Looks a password up in the password file. A file that does not exist is not worth a warning. */
export function readPgpass(target: PgpassTarget, system: System = currentSystem()): PgpassResult {
  const path = pgpassPath(system)
  try {
    const stats = statSync(path)
    if (!stats.isFile()) {
      return { warning: `The password file ${path} was ignored because it is not a plain file.` }
    }
    if (system.platform !== "win32" && (stats.mode & 0o077) !== 0) {
      return {
        warning: `The password file ${path} was ignored because other users can access it. Run: chmod 600 "${path}"`,
      }
    }
    const password = matchPgpass(readFileSync(path, "utf8"), target)
    return password ? { password } : {}
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") {
      return {}
    }
    return {
      warning: `The password file ${path} was ignored because it could not be read (${code}). Check its permissions.`,
    }
  }
}

/** Where Postgres puts its Unix socket by default. libpq looks these up as `localhost`. */
const defaultSocketDirectories = ["/tmp", "/var/run/postgresql"]

/**
 * Compares the first field of a line and returns what follows it, or `undefined`. Like libpq, it
 * follows the wanted value, so a colon in that value also matches one that is not escaped.
 */
function afterField(line: string, wanted: string): string | undefined {
  if (line.startsWith("*:")) {
    return line.slice(2)
  }
  let at = 0
  for (const character of wanted.split("")) {
    if (line.charAt(at) === "\\") {
      at++
    }
    if (line.charAt(at) !== character) {
      return undefined
    }
    at++
  }
  return line.charAt(at) === ":" ? line.slice(at + 1) : undefined
}

/** Reads the password: up to a colon, where a backslash keeps the next character. */
function readPassword(text: string): string {
  let password = ""
  for (let at = 0; at < text.length && text.charAt(at) !== ":"; at++) {
    if (text.charAt(at) === "\\" && at + 1 < text.length) {
      at++
    }
    password += text.charAt(at)
  }
  return password
}
