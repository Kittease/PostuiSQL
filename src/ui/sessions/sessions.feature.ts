import type { Focus } from "../keymap/keymap.ts"
import type { Feature } from "../panel.ts"
import { describeProfile } from "../profile-name.ts"
import { followConnection } from "../session.ts"
import { drawSessions } from "./draw.ts"
import { closeSessions, fitSessions, sessionsComponent, useStatement } from "./sessions.ts"

/** The keys of every list work too, after those of the view. */
const inList: Focus = { component: sessionsComponent, around: "list", modal: true }

/** The sessions of the server, over the panels. While they are open, the panels get no key. */
export const sessionsFeature: Feature = {
  open: (app) => {
    // They are those of the server that was left.
    followConnection(app.state, () => closeSessions(app))
  },
  close: closeSessions,
  prepare: ({ columns }, { state }) => fitSessions(state, columns),
  draw: (screen, { state, services }) => {
    if (state.sessions !== null) {
      const name = describeProfile(state) ?? "the server"
      const own = state.session.connection?.sessionId ?? null
      drawSessions(screen, state.sessions, name, services.clock.now(), own)
    }
  },
  focus: ({ sessions }) => (sessions === null ? null : inList),
  list: ({ sessions }) => sessions?.list ?? null,
  openItem: useStatement,
}
