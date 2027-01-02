// The command that shows the sessions of the server.
import type { Command } from "../command-line/registry.ts"
import { engineOfSession } from "../engine.ts"
import type { App } from "../panel.ts"
import { openSessions } from "./sessions.ts"

/** `:sessions`, from any panel. */
export function sessionsCommands(app: App): readonly Command[] {
  return [
    {
      name: "sessions",
      description: "show who is connected, and what they run",
      offered: () => {
        const { sessions, withoutSessions } = engineOfSession(app.state.session).admin
        return sessions === null ? { argument: null, description: withoutSessions } : null
      },
      run: () => openSessions(app),
    },
  ]
}
