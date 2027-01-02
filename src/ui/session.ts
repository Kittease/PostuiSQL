// The connection of the interface: opening it with the password of a profile, replacing it, and
// closing it.
import {
  type ActiveProfile,
  activeProfile,
  activeProfileOf,
  type Connection,
  ConnectionError,
  type ConnectionTarget,
  cancelledError,
  type FoundPassword,
  isCancelled,
  type Profile,
  type ScopedRef,
  Secret,
  ServerError,
  type SessionOptions,
  targetOf,
  targetOnDatabase,
  type UnsavedServer,
  visible,
} from "../core/index.ts"
import { engineOf, hasPassword, isFile } from "../engines/index.ts"
import { notify } from "./actions.ts"
import { leaveTables } from "./buffers/buffers.ts"
import { busy } from "./busy.ts"
import { countChanges } from "./changes.ts"
import { confirm, prompt } from "./components/dialog.ts"
import { shortPath } from "./file-path.ts"
import { rememberProfile, rememberTable } from "./last-session.ts"
import type { App } from "./panel.ts"
import { closeAllResults } from "./run/run.ts"
import type { AppState } from "./state.ts"

/** Whether the app is connected to that profile. */
export function isConnectedTo(state: AppState, profile: Profile): boolean {
  return state.profile?.scope === profile.scope && state.profile.name === profile.name
}

/** What to connect to, saved or not, in place of the current connection. */
interface Destination {
  /** What the user calls it: a profile, a server, or a database of the server in use. */
  readonly name: string
  readonly profile: ActiveProfile
  readonly target: ConnectionTarget
  /** The password to try first, or null to look for one. */
  readonly password: Secret | null
  readonly options: SessionOptions
  /** For another database, the connection to leave: the switch is off if it closes meanwhile. */
  readonly from: Connection | null
}

/** Names a profile among the saved ones, or gives null when it is not saved. */
function savedRef({ scope, name }: ActiveProfile): ScopedRef | null {
  return scope === null ? null : { scope, name }
}

/**
 * Connects to a profile, and closes the connection there was. The password is looked for, then
 * asked; one that was typed can be saved in the keychain. A failure is explained in a dialog and
 * leaves the current connection as it was, and so does the user who keeps the queued changes.
 * When the app is connected to that profile but on another database, goes back to its own.
 * Rejects as cancelled when the user cancels the attempt.
 */
export async function connectTo(app: App, profile: Profile): Promise<void> {
  const { state } = app
  if (isConnecting(state)) {
    return
  }
  if (isConnectedTo(state, profile)) {
    // Not `profile`: it may have been edited since, which only a new connection takes into account.
    const own = state.profile?.database ?? profile.database
    if ((state.session.connection?.target.database ?? own) !== own) {
      await switchDatabase(app, own)
    } else {
      notify(state, `Already connected to ${profile.name}.`)
    }
    return
  }
  await connectWith(app, {
    name: profile.name,
    profile: activeProfile(profile),
    target: targetOf(profile),
    password: null,
    options: {},
    from: null,
  })
}

/** A server that is not saved, as what the app is connected to. */
export function unsavedProfile(target: ConnectionTarget): ActiveProfile {
  const { host, database } = target
  const name = visible(isFile(target) ? shortPath(database) : `${host}/${database}`)
  return activeProfileOf(target, name, null)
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
  if (isConnecting(app.state)) {
    return
  }
  const profile = unsavedProfile(target)
  const { name } = profile
  await connectWith(app, { name, profile, target, password, options, from: null })
}

/**
 * Connects to another database of the same server, as the same user, with the password and the
 * options of the current connection, which is then closed. Fails, asks and rejects as `connectTo`
 * does.
 */
export async function switchDatabase(app: App, database: string): Promise<void> {
  const { state } = app
  if (isConnecting(state)) {
    return
  }
  const { profile: current, session } = state
  const { connection, password, options } = session
  if (current === null || connection === null) {
    notify(state, "Not connected. Connect to a profile first.", "warning")
    return
  }
  const name = visible(database)
  if (connection.target.database === database) {
    notify(state, `Already on the database ${name}.`)
    return
  }
  const target = targetOnDatabase(connection.target, database)
  // Without a saved profile, the name says which database it is.
  const profile = current.scope === null ? unsavedProfile(target) : current
  await connectWith(app, { name, profile, target, password, options, from: connection })
}

/** Whether a connection is opening. Says so, as another one cannot be opened meanwhile. */
function isConnecting(state: AppState): boolean {
  const { connecting } = state.session
  if (connecting === null) {
    return false
  }
  notify(
    state,
    `PostuiSQL is still connecting to ${connecting}. Cancel it first, or wait for it to end.`,
    "warning",
  )
  return true
}

/** Opens a connection, then closes the one there was. */
async function connectWith(app: App, destination: Destination): Promise<void> {
  const { state } = app
  const { session } = state
  if (!isFree(state)) {
    return
  }
  session.opening = destination.profile
  try {
    await replaceConnection(app, destination)
  } finally {
    session.opening = null
  }
}

async function replaceConnection(app: App, destination: Destination): Promise<void> {
  const { state } = app
  const { session } = state
  const { name, profile, options, from } = destination
  // Also for another database: the profile must not be edited meanwhile.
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
  const { connection, password, typed } = login
  // Asked now, and not before connecting: more changes can be made meanwhile.
  const left = from === null ? (state.profile?.name ?? "") : visible(from.target.database)
  const agreed = await mayLeave(app, left)
  if (!agreed || session.ended || from?.closed === true) {
    await connection.close()
    return
  }
  if (from !== null) {
    rememberTable(app)
  }
  showConnection(app, profile, connection, password, options)
  if (from === null) {
    rememberProfile(app)
  } else {
    notify(state, `Now on the database ${name}.`)
  }
  for (const warning of connection.warnings) {
    notify(state, warning, "warning")
  }
  app.redraw()
  const key = savedRef(profile)
  if (typed !== null && key !== null) {
    await offerToSave(app, key, typed, profile.engine)
  }
}

/** The number of the last connection that opened. One count for the program: none is used twice. */
let lastConnectionId = 0

/**
 * Makes an open connection the one of the app, and closes the one there was. It gets a number of its
 * own, which the queue takes: what is queued from now on can only be applied to this connection.
 *
 * @param password the one that opened it, to connect to other databases of the server.
 * @param options those it was opened with, for the same use.
 */
export function showConnection(
  app: App,
  profile: ActiveProfile,
  connection: Connection,
  password: Secret | null = null,
  options: SessionOptions = {},
): void {
  leaveConnection(app)
  lastConnectionId++
  app.state.queue.startFor(lastConnectionId)
  app.state.profile = profile
  app.state.session.connection = connection
  app.state.session.opening = null
  app.state.session.connectionId = lastConnectionId
  app.state.session.password = password
  app.state.session.options = options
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
export function isFree(state: AppState): boolean {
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

/**
 * Asks before what is not saved is lost with the connection. Gives false when the user stays.
 *
 * @param name what is left: a profile, or one of its databases.
 */
async function mayLeave(app: App, name: string): Promise<boolean> {
  return (
    isFree(app.state) && (await mayDropTransaction(app, name)) && (await mayDropQueue(app, name))
  )
}

/** Asks before the connection is left with an open transaction, which the server then undoes. */
async function mayDropTransaction(app: App, name: string): Promise<boolean> {
  if (!hasOpenTransaction(app.state)) {
    return true
  }
  return confirm(app, {
    title: `Leave ${name}`,
    message: `A transaction is open. Closing the connection to ${name} rolls it back: run COMMIT first to keep what it changed.`,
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
  return (
    connection !== null &&
    report.refreshing === 0 &&
    !connection.target.readOnly &&
    connection.transactionState === "in-transaction"
  )
}

/**
 * Asks before the connection is left with queued changes: they are about its database, and must not
 * be applied to another one. Gives false when the user keeps them.
 */
async function mayDropQueue(app: App, name: string): Promise<boolean> {
  const { queue, profile } = app.state
  const { length } = queue.changes
  if (length === 0 || profile === null) {
    return true
  }
  return confirm(app, {
    title: `Leave ${name}`,
    message: `${countChanges(length)} not written to the database yet. Closing the connection to ${name} drops what is queued, and undo does not bring it back.`,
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
  if (!(await mayLeave(app, profile.name))) {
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
  session.connectionId = 0
  session.password = null
  await connection?.close()
}

/** Closes the connection and forgets what was read with it. What the user typed stays. */
function leaveConnection(app: App): void {
  const { state } = app
  const { connection } = state.session
  closeAllResults(app)
  // Its history too: undo must not bring back a change for another database.
  state.queue.reset()
  leaveTables(state)
  state.profile = null
  state.session.connection = null
  state.session.connectionId = 0
  state.lastSession.reopening = null
  state.session.password = null
  state.session.options = {}
  if (connection !== null) {
    app.run(() => connection.close())
    tellFollowers(state)
  }
}

/** A connection that opened. */
interface Login {
  readonly connection: Connection
  /** The password that was given to the server, or null when there was none. */
  readonly password: Secret | null
  /** The password the user typed for it, or null when none was asked. */
  readonly typed: string | null
}

/** Tries to connect until it works. Gives null when the user gives up. */
async function logIn(app: App, destination: Destination): Promise<Login | null> {
  const { name, profile, target, password: first, options, from } = destination
  const { state } = app
  const label = `Connecting to ${name}`
  const given: GivenPassword | null =
    first === null ? null : { password: first, source: from === null ? "url" : "connection" }
  let typed: string | null = null
  for (;;) {
    const password = typed
    const attempt = await busy(app, { label }, (signal) =>
      open(app, { key: savedRef(profile), target, given, options }, password, signal),
    )
    if (attempt.connection !== null) {
      return { connection: attempt.connection, password: attempt.password, typed }
    }
    const { error, source } = attempt
    if (needsPassword(error)) {
      if (error instanceof ServerError) {
        logFailure(state, name, refusedMessage(target, error, source))
      }
      typed = await prompt(app, {
        title: `Password for ${profile.name}`,
        message: passwordMessage(target, error, source),
        kind: "password",
      })
      if (typed === null) {
        return null
      }
    } else {
      const message = failureMessage(error)
      logFailure(state, name, message)
      const again = await confirm(app, {
        title: `Could not connect to ${name}`,
        message,
        yes: "Try again",
        no: "Close",
      })
      if (!again) {
        return null
      }
    }
  }
}

/** Keeps why a connection failed among the messages: its dialog is gone once it is answered. */
function logFailure({ messages }: AppState, name: string, reason: string): void {
  messages.log.add(`Could not connect to ${name}. ${reason}`, "error")
}

/** Where a password that nobody typed came from. */
type PasswordSource = FoundPassword["source"] | "url" | "connection"

/** What came of one try. */
interface Attempt {
  readonly connection: Connection | null
  /** The password that was tried, or null when there was none. */
  readonly password: Secret | null
  readonly error: unknown
  /** Where the password came from, or null when it was typed or there was none. */
  readonly source: PasswordSource | null
}

/** A password to try before any other is looked for. */
interface GivenPassword {
  readonly password: Secret
  readonly source: PasswordSource
}

/** Where to open a connection. */
interface Server {
  /** Where its password is looked for in the keychain, or null when it is not a saved profile. */
  readonly key: ScopedRef | null
  readonly target: ConnectionTarget
  /** The password to try first, or null to look for one. */
  readonly given: GivenPassword | null
  readonly options: SessionOptions
}

/** Tries once, with the password that was typed, the one that was given, or else one that is found. */
async function open(
  { services }: App,
  { key, target, given, options }: Server,
  typed: string | null,
  signal: AbortSignal,
): Promise<Attempt> {
  let source: PasswordSource | null = null
  let password = typed === null ? null : new Secret(typed)
  try {
    if (password === null && given !== null) {
      password = given.password
      source = given.source
    }
    if (password === null && hasPassword(target)) {
      // The keychain can wait for an answer of the user, and has no signal.
      const found = await untilAborted(services.secrets.find(target, key), signal)
      password = found === null ? null : new Secret(found.password)
      source = found?.source ?? null
    }
    const revealed = password === null ? null : password.reveal()
    const connection = await services.connections.connect(target, revealed, {
      signal,
      timeoutMs: options.timeoutMs,
      applicationName: options.applicationName,
      serverOptions: options.serverOptions,
    })
    return { connection, password, error: null, source }
  } catch (error) {
    if (isCancelled(error)) {
      throw error
    }
    return { connection: null, password, error, source }
  }
}

/** Follows `promise`, or rejects as cancelled as soon as `signal` aborts. */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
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
    : error instanceof ServerError && error.problem === "wrong-password"
}

/** What the place of a password is called: only the engine of its server knows its own places. */
function placeOf(target: ConnectionTarget, source: PasswordSource): string {
  switch (source) {
    case "connection":
      return "the current connection"
    case "keychain":
      return "the system keychain"
    case "url":
      return "the URL"
    default:
      return engineOf(target).profile.passwordPlace(source)
  }
}

function passwordMessage(
  target: ConnectionTarget,
  error: unknown,
  source: PasswordSource | null,
): string {
  return error instanceof ServerError
    ? refusedMessage(target, error, source)
    : `${visible(describeTarget(target))} asks for a password.`
}

function refusedMessage(
  target: ConnectionTarget,
  error: ServerError,
  source: PasswordSource | null,
): string {
  const password = source === null ? "this password" : `the password of ${placeOf(target, source)}`
  return `The server refused ${password}: ${sentence(error)}`
}

function failureMessage(error: unknown): string {
  return error instanceof ServerError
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
  const server: Server = { key, target, given: null, options: {} }
  const { connection, error, source } = await open(app, server, typed, signal)
  if (connection !== null) {
    const { server: opened, warnings } = connection
    const described = visible(engineOf(connection.target).describeServer(opened))
    await connection.close()
    const encryption = opened.encrypted ? ", encrypted" : ", not encrypted"
    const worked = `The connection works: ${described}${isFile(target) ? "" : encryption}.`
    return {
      level: warnings.length === 0 ? "success" : "warning",
      text: [worked, ...warnings.map(visible)].join(" "),
    }
  }
  if (!needsPassword(error)) {
    return { level: "error", text: failureMessage(error) }
  }
  return error instanceof ServerError
    ? { level: "error", text: refusedMessage(target, error, source) }
    : { level: "warning", text: "The server asks for a password. Type it above to test it." }
}

/**
 * Offers to keep a password in the keychain, once for each profile when the user says no.
 *
 * @param engine that of the profile, as its target has it.
 */
export async function offerToSave(
  app: App,
  key: ScopedRef,
  password: string,
  engine: string | undefined,
): Promise<void> {
  const { state, services } = app
  const { passwords } = state
  const { scope, name } = key
  const id = `${scope}/${name}`
  if (passwords.declined.has(id)) {
    return
  }
  const status = await services.secrets.status(engine)
  if (!status.available) {
    if (!passwords.keychainReported) {
      passwords.keychainReported = true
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
    passwords.declined.add(id)
    return
  }
  try {
    const label = "Saving the password"
    await busy(app, { label, cancellable: false }, () =>
      services.secrets.set(key, password, engine),
    )
    notify(state, `The password of ${name} is saved in the system keychain.`, "success")
  } catch (error) {
    notify(state, `The password was not saved. ${sentence(error)}`, "error")
  }
}

/** Where a connection goes, as in `ada@localhost:5432/shop`, or the path of its file. */
export function describeTarget(target: ConnectionTarget): string {
  const { user, host, port, database } = target
  if (isFile(target)) {
    return database
  }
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
  const { server, target } = connection
  const described = engineOf(target).describeServer(server)
  if (isFile(target)) {
    // A whole path would leave no room for the rest. A file that is not saved already has this name.
    const place = visible(shortPath(target.database))
    return profile.name === place ? [visible(described)] : [place, visible(described)]
  }
  const parts = [describeTarget(target), described]
  return (server.encrypted ? [...parts, "TLS"] : parts).map(visible)
}
