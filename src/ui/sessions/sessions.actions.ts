// The keys of the sessions. Those that move in the list and search it are the ones of every list.
import type { Action, Binding } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import {
  closeSessions,
  copyStatement,
  refreshSessions,
  sessionsComponent,
  toggleServer,
  useStatement,
} from "./sessions.ts"

function inSessions(...keys: readonly string[]): Binding[] {
  return keys.map((sequence) => ({ context: `component:${sessionsComponent}`, keys: sequence }))
}

/** Taking a statement from the sessions, and reading them again. */
export function sessionsActions(app: App): readonly Action[] {
  return [
    {
      id: "sessions.use",
      description: "put the session's statement in the SQL panel",
      hint: { label: "use" },
      bindings: inSessions("enter"),
      run: () => useStatement(app),
    },
    {
      id: "sessions.copy",
      description: "copy the session's statement",
      hint: { label: "copy" },
      bindings: inSessions("y"),
      run: () => copyStatement(app),
    },
    {
      id: "sessions.refresh",
      description: "read the sessions again now",
      hint: { label: "refresh" },
      bindings: inSessions("R"),
      run: () => refreshSessions(app),
    },
    {
      id: "sessions.server",
      description: "show or hide the processes of the server",
      hint: { label: "server" },
      bindings: inSessions("."),
      run: () => toggleServer(app),
    },
    {
      id: "sessions.close",
      description: "close the sessions",
      hint: { label: "close", pinned: true },
      bindings: inSessions("escape", "q", "ctrl+c"),
      run: () => closeSessions(app),
    },
  ]
}
