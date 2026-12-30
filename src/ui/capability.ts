// Whether data can be edited: the one check that everything that edits goes through.
import { PgError } from "../core/index.ts"
import { notify } from "./actions.ts"
import type { Action } from "./keymap/keymap.ts"
import type { AppState } from "./state.ts"

/** Whether the profile the app is connected to is read-only. */
export function isReadOnly({ profile }: AppState): boolean {
  return profile?.readOnly === true
}

/**
 * Whether data can be edited now. When it cannot, tells the user why.
 *
 * An action with `edits` is already checked for the profile. It calls this once it knows what it is
 * about to change, and so does whatever edits without being such an action, such as a command.
 *
 * @param lock why this cell or these rows cannot be changed, as `analyzeEditability` says it,
 * without a final period, or null when they can.
 */
export function mayEdit(state: AppState, lock: string | null = null): boolean {
  if (isReadOnly(state)) {
    notify(state, "This profile is read-only. Connect with another one to edit.", "warning")
    return false
  }
  if (lock !== null) {
    notify(state, `${lock}.`, "warning")
    return false
  }
  return true
}

/**
 * The action as the app registers it. One that edits first asks `mayEdit`, and has no hint while
 * the profile is read-only.
 */
export function guardEdits(state: AppState, action: Action): Action {
  if (action.edits !== true) {
    return action
  }
  const { id, description, hint, bindings, yields, run } = action
  const guarded: Action = {
    id,
    description,
    bindings,
    edits: true,
    run: (invocation) => {
      if (mayEdit(state)) {
        run(invocation)
      }
    },
  }
  if (yields !== undefined) {
    guarded.yields = yields
  }
  if (hint !== undefined) {
    const { label, panel, pinned, when } = hint
    guarded.hint = { label, when: () => !isReadOnly(state) && (when === undefined || when()) }
    if (panel !== undefined) {
      guarded.hint.panel = panel
    }
    if (pinned !== undefined) {
      guarded.hint.pinned = pinned
    }
  }
  return guarded
}

/** What the server answers to a write in a transaction that can only read. */
const readOnlyTransaction = "25006"

/**
 * The message of an error, for the status line. The server refuses a write on a read-only profile
 * because of a transaction the user did not open: the message then starts with the real reason.
 */
export function explainError(state: AppState, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return isReadOnly(state) && error instanceof PgError && error.code === readOnlyTransaction
    ? `This profile is read-only: ${message}.`
    : message
}
