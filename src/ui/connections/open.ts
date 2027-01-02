// Opening the profiles of the first panel, each in place of the connection on the screen or beside it,
// and going from one connection to another.
import { activeProfile, isCancelled } from "../../core/index.ts"
import { notify, wrapIndex } from "../actions.ts"
import { explainError } from "../capability.ts"
import type { ListItem } from "../components/list.ts"
import type { App } from "../panel.ts"
import { profileRow } from "../profile-name.ts"
import { profileOf, temporaryOf } from "../profiles/saved.ts"
import { connectToTemporary, forgetOffer } from "../profiles/temporary.ts"
import { connectTo, unsavedProfile } from "../session.ts"
import { openStart, type Start } from "../start.ts"
import { closeWorkspace } from "./close.ts"

/** How many connections can be open. Each one costs memory, here and on its server. */
export const mostConnections = 9

/** Goes to the other connection that has a profile, or is opening it. Returns whether there is one. */
function goToOther({ id, state, workspaces }: App, row: string): boolean {
  const other = state.connections.items.find(
    (one) => one.id !== id && (one.row === row || one.next === row),
  )
  if (other !== undefined) {
    workspaces.show(other.id)
  }
  return other !== undefined
}

/** Connects to the profile of a row, in place of the connection there is. */
function replaceWith(app: App, item: ListItem): void {
  const temporary = temporaryOf(app.state, item)
  if (temporary !== null) {
    app.run(() => connectToTemporary(app, temporary))
    return
  }
  const profile = profileOf(app.state, item)
  if (profile !== null) {
    app.run(() => connectTo(app, profile))
  }
}

/** Goes to the connection of a row when it is open. Otherwise it replaces the one on the screen. */
export function openInPlace(app: App, item: ListItem): void {
  if (!goToOther(app, item.id)) {
    replaceWith(app, item)
  }
}

/** Connects a workspace that was opened for that. When it cannot, it goes away. */
async function connectOpened(app: App, start: Start, name: string): Promise<void> {
  const { state } = app
  try {
    await openStart(app, start)
  } catch (error) {
    if (!isCancelled(error)) {
      notify(state, explainError(state, error), "error")
    }
  }
  if (state.profile === null && !state.session.ended) {
    await closeWorkspace(app, name)
  }
}

/**
 * Goes to the connection of a row when it is open. Otherwise opens it in a workspace of its own, which
 * is then on the screen, and keeps the others. Without any connection, it opens where the app is.
 */
export function openBeside(app: App, item: ListItem): void {
  if (goToOther(app, item.id)) {
    return
  }
  const { state } = app
  const { profile, session, connections } = state
  const { opening } = session
  const isAlone = connections.items.length <= 1
  const isHere = [profile, opening].some(
    (own) => own !== null && profileRow(own.scope, own.name) === item.id,
  )
  if (isHere || (profile === null && (opening === null || isAlone))) {
    replaceWith(app, item)
    return
  }
  const temporary = temporaryOf(state, item)
  const saved = profileOf(state, item)
  const start: Start | null =
    temporary !== null
      ? { kind: "server", server: temporary.server }
      : saved !== null
        ? { kind: "profile", profile: saved }
        : null
  if (start === null) {
    return
  }
  if (connections.items.length >= mostConnections) {
    notify(
      state,
      `${mostConnections} connections are open, which is the most. Close one with x in Profiles.`,
      "warning",
    )
    return
  }
  if (temporary !== null) {
    forgetOffer(state, temporary)
  }
  const opened = app.workspaces.open()
  // At once: until it connects, nothing else would tell that this profile is taken.
  const next =
    start.kind === "profile" ? activeProfile(start.profile) : unsavedProfile(start.server.target)
  opened.state.session.opening = next
  opened.run(() => connectOpened(opened, start, next.name))
}

/** Says that there is nowhere to go, or gives false. */
function isOnlyOne({ state }: App): boolean {
  if (state.connections.items.length > 1) {
    return false
  }
  notify(state, "No other connection is open. Open one with o in Profiles.")
  return true
}

/** Goes that many connections further, in the order in which they were opened, around both ends. */
export function cycleConnection(app: App, step: number): void {
  const { items } = app.state.connections
  if (!isOnlyOne(app)) {
    const at = items.findIndex(({ id }) => id === app.id)
    app.workspaces.show(items[wrapIndex(at + step, items.length)]?.id ?? app.id)
  }
}

/** Goes to the connection with that number, from 1, in the order in which they were opened. */
export function goToConnection(app: App, number: number): void {
  const { state, workspaces } = app
  const { items } = state.connections
  if (isOnlyOne(app)) {
    return
  }
  const wanted = items.at(number - 1)
  if (wanted === undefined) {
    notify(state, `There is no connection ${number}. Type :connect to see them.`, "warning")
  } else {
    workspaces.show(wanted.id)
  }
}
