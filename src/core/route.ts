import type { Route } from "./connection.ts"
import { ConnectionError } from "./errors.ts"
import { orAborted } from "./turns.ts"

/**
 * What to tell when no session could be opened: the reason of its route when it has one, as the client
 * only saw a connection that closes, or else `error`. Rejects as cancelled when `signal` aborts first.
 */
export async function reasonOf(
  error: unknown,
  route: Route | undefined,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  if (route?.refusal === undefined || !(error instanceof ConnectionError)) {
    return error
  }
  if (error.problem !== "unreachable" && error.problem !== "lost") {
    return error
  }
  return (await orAborted(route.refusal(), signal)) ?? error
}
