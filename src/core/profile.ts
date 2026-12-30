import type { ConnectionTarget } from "./connection.ts"
import type { ScopedRef } from "./scope.ts"

/** A saved connection. It never holds a password. */
export interface Profile extends ScopedRef, ConnectionTarget {}
