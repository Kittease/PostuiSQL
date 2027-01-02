// The view of the sessions of the server: its connection, the list that is read again and again, and
// what is done with the statement under the cursor.
import { type Connection, cancelledError, isCancelled } from "../../core/index.ts"
import { hasPassword } from "../../sql/password.ts"
import { focusPanel, notify, openObject } from "../actions.ts"
import { createList, currentItem, goToId, setItems } from "../components/list.ts"
import { listBoxColumns } from "../components/list-box.ts"
import { copyText } from "../copy/text.ts"
import { dialectOf, engineOfSession } from "../engine.ts"
import type { App } from "../panel.ts"
import { sentence } from "../session.ts"
import type { AppState } from "../state.ts"
import { layRows } from "./rows.ts"
import type { SessionRow, SessionsView } from "./sessions.state.ts"

/** The component that has the keys while the sessions are shown. */
export const sessionsComponent = "sessions"

/** How long after an answer the list is read again. */
export const sessionsDelayMs = 2000

/** The longest that the server may take to give the list. */
const readLimitMs = 10_000

/** Shows the sessions of the server of the connection, which can be running a statement. */
export function openSessions(app: App): void {
  const { state } = app
  const { connection } = state.session
  if (connection === null) {
    notify(state, "Not connected. Press Enter on a profile, then type :sessions again.", "warning")
    return
  }
  const { sessions: rules, withoutSessions } = engineOfSession(state.session).admin
  if (rules === null) {
    notify(state, withoutSessions, "warning")
    return
  }
  closeSessions(app)
  const view: SessionsView = {
    rules,
    rows: [],
    list: createList(),
    header: "",
    columns: 0,
    missing: null,
    showsServer: false,
    readAt: null,
    failure: null,
    own: null,
    refusal: null,
    reading: false,
    unschedule: null,
    closing: new AbortController(),
  }
  state.sessions = view
  startReading(app, view)
}

/** Closes the view and its connection, also one that is still opening. */
export function closeSessions(app: App): void {
  const { state } = app
  const view = state.sessions
  if (view === null) {
    return
  }
  state.sessions = null
  // Only a search of this list can be typed over the panels while it is there.
  state.searching = null
  view.unschedule?.()
  view.unschedule = null
  view.closing.abort()
  const { own } = view
  if (own !== null) {
    app.run(() => own.close())
  }
}

/** Reads the list now, unless it is being read. */
function startReading(app: App, view: SessionsView): void {
  if (view.reading) {
    return
  }
  view.reading = true
  view.unschedule?.()
  view.unschedule = null
  app.run(() => read(app, view))
}

/** Reads the list again later. It waits while a question is open, or another connection is shown. */
function schedule(app: App, view: SessionsView): void {
  view.unschedule = app.services.clock.after(sessionsDelayMs, () => {
    if (app.state.dialogs.length > 0 || !app.isShown()) {
      schedule(app, view)
    } else {
      startReading(app, view)
    }
  })
}

/** Reads the list once. A failure leaves the last one as it was. */
async function read(app: App, view: SessionsView): Promise<void> {
  const { state, services } = app
  const { signal } = view.closing
  try {
    const connection = await connectionOf(app, view)
    const { sessions, missing } = await view.rules.list(connection, {
      signal,
      timeoutMs: readLimitMs,
    })
    if (signal.aborted) {
      return
    }
    const dialect = dialectOf(state)
    view.rows = sessions.map((session): SessionRow => {
      const { id, startedAt, statement } = session
      const isSecret = statement !== null && hasPassword(statement, dialect)
      return { id: `${id} ${startedAt ?? ""}`, session, sql: isSecret ? null : statement }
    })
    view.missing = missing
    view.readAt = services.clock.now()
    view.failure = null
    layList(state, view)
  } catch (error) {
    view.failure = isCancelled(error)
      ? `The server did not answer in ${readLimitMs / 1000} s.`
      : sentence(error)
  } finally {
    view.reading = false
    if (!signal.aborted) {
      schedule(app, view)
    }
  }
}

/** The connection to read the list with: the one of the view, opened the first time. */
async function connectionOf(app: App, view: SessionsView): Promise<Connection> {
  if (view.own !== null) {
    return view.own
  }
  const { signal } = view.closing
  if (view.refusal === null) {
    try {
      const own = await openOwn(app, signal)
      view.own = own
      return own
    } catch (error) {
      if (signal.aborted) {
        throw error
      }
      view.refusal = sentence(error)
    }
  }
  const { connection } = app.state.session
  if (connection === null || !isUnused(app.state, connection)) {
    throw new Error("Your connection is in use, or in a transaction.")
  }
  return connection
}

/** Opens a second session, as the one of the user was opened. */
async function openOwn({ state, services }: App, signal: AbortSignal): Promise<Connection> {
  const { connection, password, options } = state.session
  if (connection === null) {
    throw cancelledError()
  }
  const own = await services.connections.connect(connection.target, password?.reveal() ?? null, {
    signal,
    timeoutMs: options.timeoutMs,
    applicationName: options.applicationName,
    serverOptions: options.serverOptions,
  })
  if (signal.aborted) {
    await own.close()
    throw cancelledError()
  }
  return own
}

/** Whether nothing runs in the connection of the user, and no transaction is open there. */
function isUnused(state: AppState, { transactionState }: Connection): boolean {
  const { run, busy, report, grid } = state
  const isWorking = run.running || busy.length > 0 || report.refreshing > 0
  return !isWorking && grid?.isCounting !== true && transactionState === "idle"
}

/**
 * Lays the rows out again. The cursor stays on its session, or goes to the first one after it that is
 * still there.
 */
function layList({ session }: AppState, view: SessionsView): void {
  const { list } = view
  const shown = view.rows.filter((row) => view.showsServer || row.session.origin === "client")
  const next = list.items
    .slice(Math.max(0, list.cursor))
    .find((item) => shown.some(({ id }) => id === item.id))
  // Two columns are for the mark of the cursor.
  const own = session.connection?.sessionId ?? null
  const { header, labels } = layRows(shown, view.columns - 2, own)
  view.header = header
  setItems(
    list,
    shown.map(({ id }, index) => ({
      id,
      label: labels[index] ?? "",
      kind: "item" as const,
      depth: 0,
    })),
  )
  // While a search is typed, the cursor is on its match.
  if (next !== undefined && list.search.origin === null) {
    goToId(list, next.id)
  }
}

/** Follows the width of the screen, before each frame. */
export function fitSessions(state: AppState, screen: number): void {
  const view = state.sessions
  const columns = listBoxColumns(screen)
  if (view !== null && view.columns !== columns) {
    view.columns = columns
    layList(state, view)
  }
}

/** The session under the cursor, or null when there is none. */
export function pickedSession({ list, rows }: SessionsView): SessionRow | null {
  const id = currentItem(list)?.id
  return rows.find((row) => row.id === id) ?? null
}

/** The statement under the cursor, or null, once the user knows why it cannot be used. */
function pickedStatement(state: AppState): string | null {
  const row = state.sessions === null ? null : pickedSession(state.sessions)
  if (row === null) {
    return null
  }
  const { id, statement } = row.session
  if (row.sql === null) {
    const reason =
      statement === null
        ? `There is no statement to take from session ${id}.`
        : `The statement of session ${id} seems to hold a password, so it stays hidden.`
    notify(state, reason, "warning")
  }
  return row.sql
}

/** Closes the view, and puts the statement under the cursor in a buffer of its own. Runs nothing. */
export function useStatement(app: App): void {
  const { state } = app
  const sql = pickedStatement(state)
  if (sql !== null) {
    closeSessions(app)
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  }
}

/** Copies the statement under the cursor as it was written. */
export function copyStatement(app: App): void {
  const sql = pickedStatement(app.state)
  if (sql !== null) {
    app.run(() => copyText(app, "statement", sql))
  }
}

/** Reads the list now. Without a connection of its own, the view first tries to open one again. */
export function refreshSessions(app: App): void {
  const view = app.state.sessions
  if (view !== null) {
    if (!view.reading) {
      view.refusal = null
    }
    startReading(app, view)
  }
}

/** Shows the processes of the server, or hides them. */
export function toggleServer({ state }: App): void {
  const view = state.sessions
  if (view !== null) {
    view.showsServer = !view.showsServer
    layList(state, view)
  }
}
