// What changes when another connection comes on the screen, and what may be known of those behind.
import { addNotification } from "./actions.ts"
import { nameOf as nameOfObject } from "./buffers/buffers.ts"
import { closeLine } from "./command-line/line.ts"
import { openedDialog } from "./components/dialog.ts"
import type { ConnectionMark, OpenConnection } from "./connections.state.ts"
import { stopPlaying } from "./editor/play.ts"
import { dialectOf } from "./engine.ts"
import type { App } from "./panel.ts"
import { keysOf, leaveHiddenPanel } from "./panel-sizes/panel-sizes.ts"
import { dropSaid } from "./panel-sizes/say.ts"
import { describeProfile, profileRow } from "./profile-name.ts"
import { hasOpenTransaction } from "./session.ts"
import type { AppState, Notification } from "./state.ts"

/**
 * What a connection is up to, the most urgent first. A question of the one on the screen is there to
 * be read: only those behind wait.
 */
function markOf(state: AppState, isShown: boolean): ConnectionMark | null {
  if (!isShown && state.dialogs.length > 0) {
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
        mark: markOf(state, isShown()),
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
    tell(to, `${name}: ${message}`, level)
  }
}

/** Says something about a connection behind, with its name in it, on the one that is on the screen. */
function tell(to: AppState, message: string, level: Notification["level"]): void {
  if (addNotification(to, message, level, true)) {
    to.messages.log.add(message, level)
  }
}

/** What was last told of the questions of a connection behind. */
export interface ToldQuestion {
  /** The serial of its dialog, or 0. */
  serial: number
  message: string
}

/**
 * Says once that a connection behind has a question, which waits there: drawn over another one, a key
 * typed for that one could answer it.
 *
 * @param number the one of the connection, for the key that goes to it.
 */
export function tellQuestion(
  app: App,
  { name }: OpenConnection,
  number: number,
  told: ToldQuestion,
  to: AppState,
): void {
  const serial = openedDialog(app.state)?.serial ?? 0
  if (serial === 0 || serial === told.serial) {
    return
  }
  const keys = keysOf(app, "connection.next")
  const how = keys === null ? ":connect" : `${number}${keys}`
  told.serial = serial
  told.message = `${name} asks a question. ${how} goes to it.`
  tell(to, told.message, "warning")
}

/** Says, once for each transaction, that the connection that is left keeps one open. */
export function tellTransaction({ state }: App, to: AppState): void {
  const { session, run, busy } = state
  // An import or the changes being applied have a transaction of their own, which ends with them.
  const isOfWork = busy.length > 0 && !run.running
  if (session.toldTransaction || isOfWork || !hasOpenTransaction(state)) {
    return
  }
  session.toldTransaction = true
  const { commit, rollback } = dialectOf(state).transaction
  tell(
    to,
    `${nameOf(state)} still has a transaction open. Run ${commit} or ${rollback} there, since others can wait for it.`,
    "warning",
  )
}

/**
 * Leaves a workspace behind. The keys typed so far are dropped, so that no sequence started on one
 * connection is completed on another. A macro that is played stops, as when the editor is left. Its rows
 * are no longer counted, as when a buffer is left.
 */
export function leaveScreen({ state, keymap }: App): void {
  keymap.reset()
  for (const vim of [state.editor.vim, state.valueEditor?.editor.vim]) {
    if (vim !== undefined) {
      stopPlaying(vim)
      vim.reset()
    }
  }
  // Every connection has the same line, and its commands are those of the one on the screen.
  closeLine(state.commandLine)
  state.grid?.stopCounting()
  dropSaid(state)
}

/**
 * Gives a workspace that comes on the screen what the app has in force, from the one it replaces.
 *
 * @param told what was said of its question, which is now there to be read.
 */
export function takeScreen(app: App, from: AppState, told: ToldQuestion): void {
  const { state } = app
  state.settings = from.settings
  state.theme = from.theme
  from.notifications = from.notifications.filter(({ message }) => message !== told.message)
  // The layout is the same for all: it can have hidden this panel meanwhile.
  leaveHiddenPanel(app)
}
