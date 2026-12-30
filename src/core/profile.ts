import type { ConnectionTarget } from "./connection.ts"
import type { ScopedRef } from "./scope.ts"

/** A saved connection. It never holds a password. */
export interface Profile extends ScopedRef, ConnectionTarget {}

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
