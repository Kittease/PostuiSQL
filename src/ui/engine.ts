// Which engine the interface follows.
import type { Dialect, Engine } from "../core/index.ts"
import { defaultEngine, engineOf } from "../engines/index.ts"
import type { SessionState } from "./session.state.ts"
import type { AppState } from "./state.ts"

/** The engine of the connection, or the default one as long as there is none. */
export function engineOfSession({ connection }: SessionState): Engine {
  return connection === null ? defaultEngine() : engineOf(connection.target)
}

/** The dialect of what is in the SQL panel: that of `engineOfSession`. */
export function dialectOf({ session }: AppState): Dialect {
  return engineOfSession(session).dialect
}
