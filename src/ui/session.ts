// The connection of the interface: opening it with the password of a profile, replacing it, and
// closing it.
import {
  type Connection,
  ConnectionError,
  cancelledError,
  type FoundPassword,
  isCancelled,
  PgError,
  type Profile,
  type ScopedRef,
  targetOf,
  visible,
} from "../core/index.ts"
import { notify } from "./actions.ts"
import { busy } from "./busy.ts"
import { countChanges } from "./change.actions.ts"
import { confirm, prompt } from "./components/dialog.ts"
import type { App } from "./panel.ts"
import type { AppState } from "./state.ts"

/** Whether the app is connected to that profile. */
export function isConnectedTo(state: AppState, profile: Profile): boolean {
  return state.profile?.scope === profile.scope && state.profile.name === profile.name
}

/**
 * Connects to a profile, and closes the connection there was. The password is looked for, then
 * asked; one that was typed can be saved in the keychain. A failure is explained in a dialog and
 * leaves the current connection as it was, and so does the user who keeps the queued changes.
 * Rejects as cancelled when the user cancels the attempt.
 */
export async function connectTo(app: App, profile: Profile): Promise<void> {
  const { state } = app
  const { session } = state
  if (session.connecting !== null) {
    notify(
      state,
      `PostuiSQL is still connecting to ${session.connecting}. Cancel it first, or wait for it to end.`,
      "warning",
    )
    return
  }
  if (isConnectedTo(state, profile)) {
    notify(state, `Already connected to ${profile.name}.`)
    return
  }
  session.connecting = profile.name
  let login: Login | null
  try {
    login = await logIn(app, profile)
  } finally {
    session.connecting = null
  }
  if (login === null) {
    return
  }
  const { connection, typed } = login
  // Asked now, and not before connecting: more changes can be queued meanwhile.
  const agreed = await mayDropQueue(app)
  if (!agreed || session.ended) {
    await connection.close()
    return
  }
  showConnection(app, profile, connection)
  for (const warning of connection.warnings) {
    notify(state, warning, "warning")
  }
  app.redraw()
  if (typed !== null) {
    await offerToSave(app, profile, typed)
  }
}

/** Makes an open connection the one of the app, and closes the one there was. */
export function showConnection(app: App, profile: Profile, connection: Connection): void {
  leaveConnection(app)
  app.state.profile = profile
  app.state.session.connection = connection
  tellFollowers(app.state)
}

/**
 * Calls `follower` each time `state.session.connection` changes, once it has: what a panel shows of
 * a database goes with its connection. It is not called when the interface closes.
 */
export function followConnection({ session }: AppState, follower: () => void): void {
  session.followers.push(follower)
}

function tellFollowers({ session }: AppState): void {
  for (const follower of session.followers) {
    follower()
  }
}

/**
 * Asks before the connection is left with queued changes: they are about its database, and must not
 * be applied to another one. Gives false when the user keeps them.
 */
async function mayDropQueue(app: App): Promise<boolean> {
  const { queue, profile } = app.state
  const { length } = queue.changes
  if (length === 0 || profile === null) {
    return true
  }
  return confirm(app, {
    title: `Leave ${profile.name}`,
    message: `${countChanges(length)} not written to the database yet. Closing the connection to ${profile.name} drops what is queued, and undo does not bring it back.`,
    yes: "Drop and leave",
    no: "Stay",
    danger: true,
  })
}

/** Closes the connection, and says so. Asks first when changes are queued. */
export async function disconnect(app: App): Promise<void> {
  const { profile } = app.state
  if (profile === null) {
    notify(app.state, "Not connected.")
    return
  }
  if (!(await mayDropQueue(app))) {
    return
  }
  leaveConnection(app)
  notify(app.state, `Disconnected from ${profile.name}.`)
}

/** Closes the connection when the interface is closed, and any that would still open. */
export async function endSession({ session }: AppState): Promise<void> {
  session.ended = true
  const { connection } = session
  session.connection = null
  await connection?.close()
}

/** Closes the connection and forgets what was read with it. The text of the editor stays. */
function leaveConnection(app: App): void {
  const { state } = app
  const { connection } = state.session
  if (state.grid !== null && state.focus === "results" && state.dialogs.length === 0) {
    // A search being typed in these rows would keep the keys.
    state.searching = null
  }
  state.grid?.close()
  state.grid = null
  state.sources = []
  // Its history too: undo must not bring back a change for another database.
  state.queue.reset()
  if (state.open?.kind === "table") {
    state.open = null
  }
  state.profile = null
  state.session.connection = null
  if (connection !== null) {
    app.run(() => connection.close())
    tellFollowers(state)
  }
}

/** A connection that opened. */
interface Login {
  readonly connection: Connection
  /** The password the user typed for it, or null when none was asked. */
  readonly typed: string | null
}

/** Tries to connect until it works. Gives null when the user gives up. */
async function logIn(app: App, profile: Profile): Promise<Login | null> {
  const label = `Connecting to ${profile.name}`
  let typed: string | null = null
  for (;;) {
    const password = typed
    const attempt = await busy(app, { label }, (signal) => open(app, profile, password, signal))
    if (attempt.connection !== null) {
      return { connection: attempt.connection, typed }
    }
    const { error, source } = attempt
    if (needsPassword(error)) {
      typed = await prompt(app, {
        title: `Password for ${profile.name}`,
        message: passwordMessage(profile, error, source),
        kind: "password",
      })
      if (typed === null) {
        return null
      }
    } else {
      const again = await confirm(app, {
        title: `Could not connect to ${profile.name}`,
        message: failureMessage(error),
        yes: "Try again",
        no: "Close",
      })
      if (!again) {
        return null
      }
    }
  }
}

/** What came of one try. */
interface Attempt {
  readonly connection: Connection | null
  readonly error: unknown
  /** Where the password came from, or null when it was typed or there was none. */
  readonly source: FoundPassword["source"] | null
}

/** Tries once, with the password that was typed or else one that is found. */
async function open(
  { services }: App,
  profile: Profile,
  typed: string | null,
  signal: AbortSignal,
): Promise<Attempt> {
  const target = targetOf(profile)
  let source: Attempt["source"] = null
  try {
    let password = typed
    if (password === null) {
      const key: ScopedRef = { scope: profile.scope, name: profile.name }
      // The keychain can wait for an answer of the user, and has no signal.
      const found = await untilAborted(services.secrets.find(target, key), signal)
      password = found?.password ?? null
      source = found?.source ?? null
    }
    const connection = await services.connections.connect(target, password, { signal })
    return { connection, error: null, source }
  } catch (error) {
    if (isCancelled(error)) {
      throw error
    }
    return { connection: null, error, source }
  }
}

/** Follows `promise`, or rejects as cancelled as soon as `signal` aborts. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(cancelledError())
    if (signal.aborted) {
      abort()
    }
    signal.addEventListener("abort", abort)
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

/** Whether another password could open the connection: there was none, or it was refused. */
function needsPassword(error: unknown): boolean {
  return error instanceof ConnectionError
    ? error.problem === "password-missing"
    : error instanceof PgError && error.code === "28P01"
}

const sources: Readonly<Record<FoundPassword["source"], string>> = {
  keychain: "the password of the system keychain",
  environment: "the password of PGPASSWORD",
  pgpass: "the password of the pgpass file",
}

function passwordMessage(profile: Profile, error: unknown, source: Attempt["source"]): string {
  if (error instanceof PgError) {
    return `The server refused ${source === null ? "this password" : sources[source]}: ${sentence(error)}`
  }
  return `${visible(describeTarget(profile))} asks for a password.`
}

function failureMessage(error: unknown): string {
  return error instanceof PgError
    ? `The server refused the connection: ${sentence(error)}`
    : sentence(error)
}

/** The message of an error, which may come from a server, as a sentence on one line. */
export function sentence(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const line = visible(message.replace(/\s*\n\s*/g, " ").trim())
  return /[.!?]$/.test(line) ? line : `${line}.`
}

/** Offers to keep a password that worked, once for each profile when the user says no. */
async function offerToSave(app: App, profile: Profile, password: string): Promise<void> {
  const { state, services } = app
  const { session } = state
  const { scope, name } = profile
  const key: ScopedRef = { scope, name }
  const id = `${scope}/${name}`
  if (session.declined.has(id)) {
    return
  }
  const status = await services.secrets.status()
  if (!status.available) {
    if (!session.keychainReported) {
      session.keychainReported = true
      notify(state, `The password cannot be saved. ${status.reason}`, "warning")
    }
    return
  }
  const accepted = await confirm(app, {
    title: "Save the password?",
    message: `Keep the password of ${name} in the system keychain, so that PostuiSQL does not ask for it again.`,
    yes: "Save",
    no: "Not now",
  })
  if (!accepted) {
    session.declined.add(id)
    return
  }
  try {
    const label = "Saving the password"
    await busy(app, { label, cancellable: false }, () => services.secrets.set(key, password))
    notify(state, `The password of ${name} is saved in the system keychain.`, "success")
  } catch (error) {
    notify(state, `The password was not saved. ${sentence(error)}`, "error")
  }
}

/** Where a profile connects, as in `ada@localhost:5432/shop`. */
function describeTarget({ user, host, port, database }: Profile): string {
  return `${user}@${host.includes(":") ? `[${host}]` : host}:${port}/${database}`
}

/**
 * What the status line says about the connection, from the most to the least useful part. Empty
 * without a connection.
 */
export function describeConnection({ profile, session }: AppState): readonly string[] {
  const { connection } = session
  if (profile === null || connection === null) {
    return []
  }
  const { version, encrypted } = connection.server
  const parts = [describeTarget(profile), `PostgreSQL ${version}`]
  return (encrypted ? [...parts, "TLS"] : parts).map(visible)
}
