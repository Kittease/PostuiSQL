// The connection of the interface: opening it with the password of a profile, replacing it, and
// closing it.
import {
  type ActiveProfile,
  activeProfile,
  type Connection,
  ConnectionError,
  type ConnectionTarget,
  cancelledError,
  type FoundPassword,
  isCancelled,
  PgError,
  type Profile,
  type ScopedRef,
  type SessionOptions,
  targetOf,
  visible,
} from "../core/index.ts"
import { notify } from "./actions.ts"
import { busy } from "./busy.ts"
import { countChanges } from "./change.actions.ts"
import { confirm, prompt } from "./components/dialog.ts"
import { rememberProfile, rememberTable } from "./last-session.ts"
import type { App } from "./panel.ts"
import { closeResults } from "./run/run.ts"
import type { AppState } from "./state.ts"

/** Whether the app is connected to that profile. */
export function isConnectedTo(state: AppState, profile: Profile): boolean {
  return state.profile?.scope === profile.scope && state.profile.name === profile.name
}

/** A server to connect to that is not a saved profile, as a URL describes it. */
export interface UnsavedServer {
  readonly target: ConnectionTarget
  /** The password that came with it, or null. Never log, print or save it. */
  readonly password: string | null
  readonly options: SessionOptions
  /** What the user should know about the way it was given, as sentences. */
  readonly warnings: readonly string[]
}

/** What to connect to, saved or not. */
interface Destination {
  readonly profile: ActiveProfile
  readonly target: ConnectionTarget
  /** The password to try first, or null to look for one. */
  readonly password: string | null
  readonly options: SessionOptions
}

/** Names a profile among the saved ones, or gives null when it is not saved. */
function savedRef({ scope, name }: ActiveProfile): ScopedRef | null {
  return scope === null ? null : { scope, name }
}

/**
 * Connects to a profile, and closes the connection there was. The password is looked for, then
 * asked; one that was typed can be saved in the keychain. A failure is explained in a dialog and
 * leaves the current connection as it was, and so does the user who keeps the queued changes.
 * Rejects as cancelled when the user cancels the attempt.
 */
export async function connectTo(app: App, profile: Profile): Promise<void> {
  const { state } = app
  if (state.session.connecting === null && isConnectedTo(state, profile)) {
    notify(state, `Already connected to ${profile.name}.`)
    return
  }
  await connectWith(app, {
    profile: activeProfile(profile),
    target: targetOf(profile),
    password: null,
    options: {},
  })
}

/**
 * Connects to a server that is not a saved profile, as `connectTo` does. Its password is never
 * offered to the keychain, nor looked for there.
 */
export async function connectToServer(app: App, server: UnsavedServer): Promise<void> {
  const { target, password, options, warnings } = server
  for (const warning of warnings) {
    notify(app.state, warning, "warning")
  }
  const { host, port, database, user, sslMode, sslRootCert, readOnly } = target
  const name = visible(`${host}/${database}`)
  await connectWith(app, {
    profile: {
      scope: null,
      name,
      host,
      port,
      database,
      user,
      sslMode,
      sslRootCert,
      readOnly,
    },
    target,
    password,
    options,
  })
}

async function connectWith(app: App, destination: Destination): Promise<void> {
  const { state } = app
  const { session } = state
  const { profile } = destination
  if (session.connecting !== null) {
    notify(
      state,
      `PostuiSQL is still connecting to ${session.connecting}. Cancel it first, or wait for it to end.`,
      "warning",
    )
    return
  }
  if (!isFree(state)) {
    return
  }
  session.connecting = profile.name
  let login: Login | null
  try {
    login = await logIn(app, destination)
  } finally {
    session.connecting = null
  }
  if (login === null) {
    return
  }
  const { connection, typed } = login
  // Asked now, and not before connecting: more changes can be made meanwhile.
  const agreed = await mayLeave(app)
  if (!agreed || session.ended) {
    await connection.close()
    return
  }
  showConnection(app, profile, connection)
  rememberProfile(app)
  for (const warning of connection.warnings) {
    notify(state, warning, "warning")
  }
  app.redraw()
  const key = savedRef(profile)
  if (typed !== null && key !== null) {
    await offerToSave(app, key, typed)
  }
}

/** Makes an open connection the one of the app, and closes the one there was. */
export function showConnection(app: App, profile: ActiveProfile, connection: Connection): void {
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
 * Whether no statement runs, and says so when one does: closing the connection would not tell
 * whether it was committed.
 */
function isFree(state: AppState): boolean {
  if (!state.run.running) {
    return true
  }
  notify(
    state,
    `A statement is running on ${state.profile?.name ?? "the server"}. Cancel it first, or wait for it to end.`,
    "warning",
  )
  return false
}

/** Asks before what is not saved is lost with the connection. Gives false when the user stays. */
async function mayLeave(app: App): Promise<boolean> {
  return isFree(app.state) && (await mayDropTransaction(app)) && (await mayDropQueue(app))
}

/** Asks before the connection is left with an open transaction, which the server then undoes. */
async function mayDropTransaction(app: App): Promise<boolean> {
  const { profile } = app.state
  if (profile === null || !hasOpenTransaction(app.state)) {
    return true
  }
  return confirm(app, {
    title: `Leave ${profile.name}`,
    message: `A transaction is open. Closing the connection to ${profile.name} rolls it back: run COMMIT first to keep what it changed.`,
    yes: "Roll back and leave",
    no: "Stay",
    danger: true,
  })
}

/**
 * Whether the user opened a transaction that can have changes to lose. Those that a report runs its
 * queries in only read.
 */
export function hasOpenTransaction({ session, report }: AppState): boolean {
  const { connection } = session
  const isRefreshing = (report.opened?.stop ?? null) !== null
  return (
    connection !== null &&
    !isRefreshing &&
    !connection.target.readOnly &&
    connection.transactionState === "in-transaction"
  )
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
  if (!(await mayLeave(app))) {
    return
  }
  rememberTable(app)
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
  closeResults(app)
  // Its history too: undo must not bring back a change for another database.
  state.queue.reset()
  if (state.open?.kind === "table") {
    state.open = null
  }
  state.profile = null
  state.session.connection = null
  state.lastSession.reopening = null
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
async function logIn(app: App, destination: Destination): Promise<Login | null> {
  const { profile, target, password: given, options } = destination
  const label = `Connecting to ${profile.name}`
  let typed: string | null = null
  for (;;) {
    const password = typed
    const attempt = await busy(app, { label }, (signal) =>
      open(app, { key: savedRef(profile), target, password: given, options }, password, signal),
    )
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

/** Where a password that nobody typed came from. */
type PasswordSource = FoundPassword["source"] | "url"

/** What came of one try. */
interface Attempt {
  readonly connection: Connection | null
  readonly error: unknown
  /** Where the password came from, or null when it was typed or there was none. */
  readonly source: PasswordSource | null
}

/** Where to open a connection. */
interface Server {
  /** Where its password is looked for in the keychain, or null when it is not a saved profile. */
  readonly key: ScopedRef | null
  readonly target: ConnectionTarget
  /** The password to try first, or null to look for one. */
  readonly password: string | null
  readonly options: SessionOptions
}

/** Tries once, with the password that was typed, the one that was given, or else one that is found. */
async function open(
  { services }: App,
  { key, target, password: given, options }: Server,
  typed: string | null,
  signal: AbortSignal,
): Promise<Attempt> {
  let source: Attempt["source"] = null
  try {
    let password = typed ?? given
    if (typed === null && given !== null) {
      source = "url"
    }
    if (password === null) {
      // The keychain can wait for an answer of the user, and has no signal.
      const found = await untilAborted(services.secrets.find(target, key), signal)
      password = found?.password ?? null
      source = found?.source ?? null
    }
    const connection = await services.connections.connect(target, password, {
      signal,
      timeoutMs: options.timeoutMs,
      applicationName: options.applicationName,
      serverOptions: options.serverOptions,
    })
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

const sources: Readonly<Record<PasswordSource, string>> = {
  keychain: "the password of the system keychain",
  environment: "the password of PGPASSWORD",
  pgpass: "the password of the pgpass file",
  url: "the password of the URL",
}

function passwordMessage(
  profile: ActiveProfile,
  error: unknown,
  source: Attempt["source"],
): string {
  return error instanceof PgError
    ? refusedMessage(error, source)
    : `${visible(describeTarget(profile))} asks for a password.`
}

function refusedMessage(error: PgError, source: Attempt["source"]): string {
  return `The server refused ${source === null ? "this password" : sources[source]}: ${sentence(error)}`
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

/** What came of `testConnection`. */
export interface ConnectionTest {
  readonly level: "success" | "warning" | "error"
  /** One sentence or more for the user. */
  readonly text: string
}

/**
 * Opens a connection and closes it at once. The one of the interface stays as it is. Rejects as
 * cancelled when the signal is aborted.
 *
 * @param key where the password is looked for in the keychain, or null for a profile not saved yet.
 * @param typed the password to use, or null to look for one.
 */
export async function testConnection(
  app: App,
  target: ConnectionTarget,
  key: ScopedRef | null,
  typed: string | null,
  signal: AbortSignal,
): Promise<ConnectionTest> {
  const server: Server = { key, target, password: null, options: {} }
  const { connection, error, source } = await open(app, server, typed, signal)
  if (connection !== null) {
    const { version, encrypted } = connection.server
    const { warnings } = connection
    await connection.close()
    const worked = `The connection works: PostgreSQL ${visible(version)}, ${encrypted ? "encrypted" : "not encrypted"}.`
    return {
      level: warnings.length === 0 ? "success" : "warning",
      text: [worked, ...warnings.map(visible)].join(" "),
    }
  }
  if (!needsPassword(error)) {
    return { level: "error", text: failureMessage(error) }
  }
  return error instanceof PgError
    ? { level: "error", text: refusedMessage(error, source) }
    : { level: "warning", text: "The server asks for a password. Type it above to test it." }
}

/** Offers to keep a password in the keychain, once for each profile when the user says no. */
export async function offerToSave(app: App, key: ScopedRef, password: string): Promise<void> {
  const { state, services } = app
  const { session } = state
  const { scope, name } = key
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
function describeTarget({ user, host, port, database }: ActiveProfile): string {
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
