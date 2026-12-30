import type { ConnectionTarget } from "./connection.ts"
import type { Scope, ScopedRef } from "./scope.ts"

/** A saved connection. It never holds a password. */
export interface Profile extends ScopedRef, ConnectionTarget {}

/** What the interface is connected to: a saved profile, or a server that a URL describes. */
export interface ActiveProfile extends ConnectionTarget {
  /** Where the profile is saved, or null when it is not: nothing may then be kept about it. */
  readonly scope: Scope | null
  /** The name of the profile. Without one, `host/database`, which no saved profile can be called. */
  readonly name: string
}

/** A saved profile as the one that is connected: a copy, which the native build would make too. */
export function activeProfile(profile: Profile): ActiveProfile {
  return {
    scope: profile.scope,
    name: profile.name,
    host: profile.host,
    port: profile.port,
    database: profile.database,
    user: profile.user,
    sslMode: profile.sslMode,
    sslRootCert: profile.sslRootCert,
    readOnly: profile.readOnly,
  }
}

/**
 * Keeps only what says where to connect. Use it to pass a `Profile` where a `ConnectionTarget` is
 * expected: the native build copies an object that changes type, and this makes the copy explicit.
 */
export function targetOf(profile: Profile): ConnectionTarget {
  return {
    host: profile.host,
    port: profile.port,
    database: profile.database,
    user: profile.user,
    sslMode: profile.sslMode,
    sslRootCert: profile.sslRootCert,
    readOnly: profile.readOnly,
  }
}
