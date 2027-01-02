// Closing one connection among several. The last one is only disconnected: its panels stay.
import { addNotification, notify } from "../actions.ts"
import { currentItem } from "../components/list.ts"
import { connectionOfRow } from "../connection-name.ts"
import type { App } from "../panel.ts"
import { askBeforeLeaving, hasUnsaved, type Leaving, unsavedOf } from "../quit/quit.ts"
import { disconnect, isFree } from "../session.ts"

/** Closing a connection, in the words of the question of `quit`. */
function closing(name: string): Leaving {
  return { title: `Close ${name}`, verb: "close", capital: "Close", doing: "Closing it" }
}

/**
 * Closes a workspace, with its connection if it has one. Asks first, over that connection, when text or
 * changes would be lost. It stays when the user does, and when it is the only one: it is then only
 * disconnected.
 *
 * @param name what the user calls it.
 */
export async function closeWorkspace(app: App, name: string): Promise<void> {
  const { state } = app
  // The others can go away while the question waits.
  const isAlone = () => state.connections.items.length <= 1
  const unsaved = unsavedOf(state)
  const mustAsk = !isAlone() && hasUnsaved(unsaved)
  if (mustAsk && !(await askBeforeLeaving(app, unsaved, closing(name)))) {
    return
  }
  if (isAlone()) {
    if (state.profile !== null) {
      await disconnect(app)
    }
    return
  }
  if (state.profile !== null) {
    // Already with its name: the one that is then on the screen says it as it is.
    addNotification(state, `Disconnected from ${name}.`, "info", true)
  }
  app.workspaces.close(app.id)
}

/** The app of a connection that is open, or null when it is closed by now. */
function appOf(app: App, id: number): App | null {
  const found: App[] = []
  app.everyWorkspace((one) => {
    if (one.id === id) {
      found.push(one)
    }
  })
  return found[0] ?? null
}

/** Closes the connection of the row under the cursor of Profiles, or the only one there is. */
export function closeCurrent(app: App): void {
  const { state } = app
  const { items } = state.connections
  if (items.length <= 1) {
    app.run(() => disconnect(app))
    return
  }
  const row = currentItem(state.profiles.list)
  const isIdle = state.profile === null && state.session.opening === null
  const wanted =
    (row === undefined ? undefined : connectionOfRow(state, row.id)) ??
    // No row stands for what is on the screen: it could not open, and was kept for its text.
    (isIdle ? items.find(({ isShown }) => isShown) : undefined)
  const closed = wanted === undefined ? null : appOf(app, wanted.id)
  if (wanted === undefined || closed === null) {
    notify(state, `${row?.label ?? "This profile"} is not open.`)
    return
  }
  const { name } = wanted
  if (closed.isShown()) {
    if (!isFree(state)) {
      return
    }
  } else if (closed.state.run.running) {
    notify(
      state,
      `A statement is running on ${name}. Go to it to cancel it, or wait for it to end.`,
      "warning",
    )
    return
  } else if (hasUnsaved(unsavedOf(closed.state))) {
    // A question is only asked over what it is about.
    app.workspaces.show(closed.id)
  }
  closed.run(() => closeWorkspace(closed, name))
}
