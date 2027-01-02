// Opens the connections that the program uses: when the server drops one, its next call connects again.
import type { Connection, ConnectionTarget } from "../core/connection.ts"
import { Secret } from "../core/index.ts"
import { LastingConnection } from "../core/lasting.ts"
import { type ConnectOptions, connect } from "./connection.ts"

/**
 * Opens a connection, as `ConnectionService.connect` describes. It keeps the password in memory to
 * connect again with the same options.
 */
export async function openConnection(
  target: ConnectionTarget,
  password: string | null,
  options: ConnectOptions = {},
): Promise<Connection> {
  const secret = password === null ? null : new Secret(password)
  const session = await connect(target, password, options)
  const { timeoutMs, applicationName, statementTimeoutMs, serverOptions, route } = options
  return new LastingConnection(
    session,
    (signal) =>
      connect(target, secret === null ? null : secret.reveal(), {
        signal,
        timeoutMs,
        applicationName,
        statementTimeoutMs,
        serverOptions,
        route,
      }),
    route,
  )
}
