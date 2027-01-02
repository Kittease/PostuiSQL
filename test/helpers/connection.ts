// What the integration tests of the connection share. They also run as native executables.
import assert from "node:assert/strict"
import type { Connection, ConnectionTarget } from "../../src/core/connection.ts"
import { ConnectionError, PgError } from "../../src/core/errors.ts"
import { type ConnectOptions, connect } from "../../src/pg/connection.ts"
import { parseConnectionString, resolveParams } from "../../src/pg/params.ts"
import type { TestDatabase } from "./db.ts"

/** Opens connections to one test database. */
export interface TestConnections {
  /** The test database as its owner, with some fields replaced. */
  targetWith(changes?: Partial<ConnectionTarget>): ConnectionTarget
  /**
   * Gives a connection to `use`, then closes it. The password of each role of the development
   * server is its name.
   */
  withConnection(
    target: ConnectionTarget,
    use: (connection: Connection) => Promise<void>,
    options?: ConnectOptions,
  ): Promise<void>
}

/** Lets a busy server take longer than the 10 seconds it has otherwise. */
export const patient: ConnectOptions = { timeoutMs: 60_000 }

/** Prepares connections to a test database. */
export function connectionsTo(db: TestDatabase): TestConnections {
  return {
    targetWith: (changes = {}) => {
      const params = resolveParams({ explicit: parseConnectionString(db.url()).options })
      return {
        host: changes.host ?? params.host,
        port: changes.port ?? params.port,
        database: changes.database ?? params.database,
        user: changes.user ?? params.user,
        sslMode: changes.sslMode ?? "prefer",
        sslRootCert: changes.sslRootCert ?? null,
        readOnly: changes.readOnly ?? false,
      }
    },
    withConnection: async (target, use, options = {}) => {
      const connection = await connect(target, target.user, { ...patient, ...options })
      try {
        await use(connection)
      } finally {
        await connection.close()
      }
    },
  }
}

/** Waits for `promise` to reject and returns the error. */
export async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error("It did not fail.")
}

/**
 * Waits until the call that was just made is on its way to the server, when no other one is before it.
 * To stop it then never comes too early, nor too late on a machine that stops for a moment: no answer
 * was read yet. A `LastingConnection` sends later, as it first looks whether its session dropped.
 *
 * A call leaves in microtasks, and `nextTick` waits until none is left, before the program reads
 * anything. `setImmediate` does not promise it: natively, an answer that is there can be read first.
 * In a loop, wait for something else: nothing is ever read between two calls of this function.
 */
export async function sent(): Promise<void> {
  // Outside of a microtask, `nextTick` would come before them.
  await Promise.resolve()
  await new Promise<void>((resolve) => {
    process.nextTick(resolve)
  })
}

/** Compares two values of one type, which scriptc needs to compile the comparison. */
export function same<T>(actual: T, expected: T): void {
  assert.deepEqual(actual, expected)
}

/** Waits for the server to refuse, and returns its error. */
export async function pgErrorOf(promise: Promise<unknown>): Promise<PgError> {
  const error = await errorOf(promise)
  assert.ok(error instanceof PgError, String(error))
  return error
}

/** Waits for the connection to fail, and returns the error. */
export async function connectionErrorOf(promise: Promise<unknown>): Promise<ConnectionError> {
  const error = await errorOf(promise)
  assert.ok(error instanceof ConnectionError, String(error))
  return error
}

/** The only value of the only row of the last result. */
export async function readValue(
  connection: Connection,
  sql: string,
): Promise<string | null | undefined> {
  const results = await connection.query(sql)
  return results.at(-1)?.rows[0]?.[0]
}
