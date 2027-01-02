// What changes when another connection comes on the screen, and what may be known of those behind.
import { addNotification } from "./actions.ts"
import { nameOf as nameOfObject } from "./buffers/buffers.ts"
import { closeLine } from "./command-line/line.ts"
import type { ConnectionMark, OpenConnection } from "./connections.state.ts"
import type { App } from "./panel.ts"
import { leaveHiddenPanel } from "./panel-sizes/panel-sizes.ts"
import { dropSaid } from "./panel-sizes/say.ts"
import { describeProfile, profileRow } from "./profile-name.ts"
import { hasOpenTransaction } from "./session.ts"
import type { AppState } from "./state.ts"

/** What a connection is up to, the most urgent first. */
function markOf(state: AppState): ConnectionMark | null {
  if (state.dialogs.length > 0) {
    return "question"
  }
  if (state.run.running || state.busy.length > 0) {
    return "running"
  }
  if (hasOpenTransaction(state)) {
    return "transaction"
  }
  return state.queue.changes.length > 0 ? "queued" : null
}

/** The name of the connection of a workspace, or null when it has none and opens none. */
function nameOf(state: AppState): string | null {
  return describeProfile(state) ?? state.session.opening?.name ?? null
}

/**
 * Describes the connection of a workspace, or gives null when it has none and opens none.
 *
 * @param isAlone whether there is no other workspace. Otherwise each one is described, so that the user
 * can go to all of them.
 */
export function describeWorkspace(
  { id, state, isShown }: App,
  isAlone: boolean,
): OpenConnection | null {
  const { profile, session, queue, open } = state
  const { opening } = session
  const name = nameOf(state) ?? (isAlone ? null : "not connected")
  return name === null
    ? null
    : {
        id,
        name,
        scope: profile?.scope ?? null,
        row: profile === null ? null : profileRow(profile.scope, profile.name),
        next: opening === null ? null : profileRow(opening.scope, opening.name),
        readOnly: session.connection?.target.readOnly ?? false,
        isShown: isShown(),
        mark: markOf(state),
        queued: queue.changes.length,
        open: open === null ? null : nameOfObject(open),
      }
}

/**
 * Moves the messages of a connection behind to the one on the screen, with its name before them. One
 * that came from another connection has a name already, and was kept for `:messages` then.
 */
export function moveMessages(from: AppState, to: AppState): void {
  const { notifications } = from
  if (notifications.length === 0) {
    return
  }
  from.notifications = []
  const name = nameOf(from)
  for (const { message, level, isNamed } of notifications) {
    if (isNamed || name === null) {
      addNotification(to, message, level, isNamed)
      continue
    }
    const named = `${name}: ${message}`
    if (addNotification(to, named, level, true)) {
      to.messages.log.add(named, level)
    }
  }
}

/**
 * Leaves a workspace behind. The keys typed so far are dropped, so that no sequence started on one
 * connection is completed on another. Its rows are no longer counted, as when a buffer is left.
 */
export function leaveScreen({ state, keymap }: App): void {
  keymap.reset()
  state.editor.vim.reset()
  state.valueEditor?.editor.vim.reset()
  // Every connection has the same line, and its commands are those of the one on the screen.
  closeLine(state.commandLine)
  state.grid?.stopCounting()
  dropSaid(state)
}

/** Gives a workspace that comes on the screen what the app has in force, from the one it replaces. */
export function takeScreen(app: App, { settings, theme }: AppState): void {
  const { state } = app
  state.settings = settings
  state.theme = theme
  // The layout is the same for all: it can have hidden this panel meanwhile.
  leaveHiddenPanel(app)
}
