import type { ChannelBinding, ConnectionTarget, SslMode } from "./connection.ts"
import type { Scope, ScopedRef } from "./scope.ts"

/** A saved connection. It never holds a password. */
export interface Profile extends ScopedRef, ConnectionTarget {}

/** What the interface is connected to: a saved profile, or a server that a URL describes. */
export interface ActiveProfile extends ConnectionTarget {
  /** Where the profile is saved, or null when it is not: nothing may then be kept about it. */
  readonly scope: Scope | null
  /**
   * The name of the profile. Without one, `host/database` or `folder/file`, which no saved profile can
   * be called.
   */
  readonly name: string
}

/**
 * A profile that is connected, under a name. Like every copy of a profile or a target, which the
 * native build would make too, it keeps the engine: without it, the server would be taken for one of
 * PostgreSQL, and could be offered its passwords. It keeps the SSH server too: without it, the password
 * would go to what this machine calls by the name of the host.
 *
 * With an SSH server, what the target can do without is `undefined` rather than absent: a literal for
 * each combination would double those below, and the native build refuses a key that is added later.
 *
 * @param scope null when the profile is not saved.
 */
export function activeProfileOf(
  target: ConnectionTarget,
  name: string,
  scope: Scope | null,
): ActiveProfile {
  const { host, port, database, user, sslMode, sslRootCert, readOnly, engine } = target
  const { channelBinding, allowCleartextPassword, ssh } = target
  if (ssh !== undefined) {
    return {
      scope,
      name,
      host,
      port,
      database,
      user,
      sslMode,
      sslRootCert,
      readOnly,
      channelBinding,
      engine,
      allowCleartextPassword,
      ssh,
    }
  }
  if (engine === undefined && channelBinding !== undefined) {
    return {
      scope,
      name,
      host,
      port,
      database,
      user,
      sslMode,
      sslRootCert,
      readOnly,
      channelBinding,
    }
  }
  if (engine !== undefined && target.allowCleartextPassword === true) {
    return {
      scope,
      name,
      host,
      port,
      database,
      user,
      sslMode,
      sslRootCert,
      readOnly,
      engine,
      allowCleartextPassword: true,
    }
  }
  return engine === undefined
    ? { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly }
    : { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly, engine }
}

/** A saved profile as the one that is connected. */
export function activeProfile(profile: Profile): ActiveProfile {
  return activeProfileOf(targetOf(profile), profile.name, profile.scope)
}

/** The profile of a target. */
export function profileOf({ scope, name }: ScopedRef, target: ConnectionTarget): Profile {
  const { host, port, database, user, sslMode, sslRootCert, readOnly, engine } = target
  const { channelBinding, allowCleartextPassword, ssh } = target
  if (ssh !== undefined) {
    return {
      scope,
      name,
      host,
      port,
      database,
      user,
      sslMode,
      sslRootCert,
      readOnly,
      channelBinding,
      engine,
      allowCleartextPassword,
      ssh,
    }
  }
  if (engine === undefined && channelBinding !== undefined) {
    return {
      scope,
      name,
      host,
      port,
      database,
      user,
      sslMode,
      sslRootCert,
      readOnly,
      channelBinding,
    }
  }
  if (engine !== undefined && target.allowCleartextPassword === true) {
    return {
      scope,
      name,
      host,
      port,
      database,
      user,
      sslMode,
      sslRootCert,
      readOnly,
      engine,
      allowCleartextPassword: true,
    }
  }
  return engine === undefined
    ? { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly }
    : { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly, engine }
}

/** The same profile under another name. */
export function profileWithName(profile: Profile, name: string): Profile {
  return profileOf({ scope: profile.scope, name }, targetOf(profile))
}

/**
 * The target of a database that is a file. It has no server: what would describe one is empty, and
 * means nothing.
 *
 * @param engine the id of its engine.
 * @param path the whole path of the file.
 */
export function fileTarget(engine: string, path: string, readOnly: boolean): ConnectionTarget {
  return {
    host: "",
    port: 0,
    database: path,
    user: "",
    sslMode: "disable",
    sslRootCert: null,
    readOnly,
    engine,
  }
}

/** The profile of a database that is a file, as `fileTarget`. */
export function fileProfile(
  { scope, name }: ScopedRef,
  engine: string,
  path: string,
  readOnly: boolean,
): Profile {
  return {
    scope,
    name,
    host: "",
    port: 0,
    database: path,
    user: "",
    sslMode: "disable",
    sslRootCert: null,
    readOnly,
    engine,
  }
}

/** The same target on another database of its server. */
export function targetOnDatabase(target: ConnectionTarget, database: string): ConnectionTarget {
  const { host, port, user, sslMode, sslRootCert, readOnly, engine } = target
  const allowCleartextPassword = target.allowCleartextPassword === true
  return serverTarget(
    { host, port, database, user, sslMode, sslRootCert, readOnly },
    engine ?? null,
    allowCleartextPassword,
    target.channelBinding ?? null,
    target.ssh ?? null,
  )
}

/** The seven things that every target says. */
export interface ServerPlace {
  readonly host: string
  readonly port: number
  readonly database: string
  readonly user: string
  readonly sslMode: SslMode
  readonly sslRootCert: string | null
  readonly readOnly: boolean
}

/**
 * The target of a server. What is the default of a target is left out of it.
 *
 * @param engine null for PostgreSQL.
 * @param channelBinding null when nobody chose. Only PostgreSQL has it: it is left out with another
 * engine.
 * @param ssh the SSH server that leads to it, or null.
 */
export function serverTarget(
  { host, port, database, user, sslMode, sslRootCert, readOnly }: ServerPlace,
  engine: string | null,
  allowCleartextPassword: boolean,
  channelBinding: ChannelBinding | null,
  ssh: string | null,
): ConnectionTarget {
  if (ssh !== null) {
    return {
      host,
      port,
      database,
      user,
      sslMode,
      sslRootCert,
      readOnly,
      channelBinding: engine === null && channelBinding !== null ? channelBinding : undefined,
      engine: engine === null ? undefined : engine,
      allowCleartextPassword: engine !== null && allowCleartextPassword ? true : undefined,
      ssh,
    }
  }
  if (engine === null) {
    return channelBinding === null
      ? { host, port, database, user, sslMode, sslRootCert, readOnly }
      : { host, port, database, user, sslMode, sslRootCert, readOnly, channelBinding }
  }
  return allowCleartextPassword
    ? {
        host,
        port,
        database,
        user,
        sslMode,
        sslRootCert,
        readOnly,
        engine,
        allowCleartextPassword,
      }
    : { host, port, database, user, sslMode, sslRootCert, readOnly, engine }
}

/** Whether a text has characters that cannot be shown as they are, such as a line break. */
export function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code < 32 || code === 127) {
      return true
    }
  }
  return false
}

/** Says why a profile cannot have that name, as the end of a sentence, or null when it can. */
export function profileNameRule(name: string): string | null {
  if (name === "" || name !== name.trim() || hasControlCharacter(name)) {
    return "is not a valid name. Use a name without spaces around it or control characters."
  }
  // Keychain entries are filed under `<directory>/<name>`: with a slash in the name, a repository
  // could ask for the password of another one that is inside it.
  if (name.includes("/")) {
    return "is not a valid name. Use a name without a slash."
  }
  return name === "__proto__" ? "is not a valid name. Choose another one." : null
}

// A host name, an IPv6 address, or the directory of a Unix socket.
const hostPattern = /^([^\s/@,:[\]]+|[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*(%[^\s/@,:[\]]+)?|\/.*)$/i

/** Whether a profile can have that host: one name, an address or the directory of a socket. */
export function isProfileHost(host: string): boolean {
  return hostPattern.test(host) && !hasControlCharacter(host)
}

/**
 * Keeps only what says where to connect. Use it to pass a `Profile` where a `ConnectionTarget` is
 * expected: the native build copies an object that changes type, and this makes the copy explicit.
 */
export function targetOf(profile: Profile): ConnectionTarget {
  const { host, port, database, user, sslMode, sslRootCert, readOnly, engine } = profile
  return serverTarget(
    { host, port, database, user, sslMode, sslRootCert, readOnly },
    engine ?? null,
    profile.allowCleartextPassword === true,
    profile.channelBinding ?? null,
    profile.ssh ?? null,
  )
}
