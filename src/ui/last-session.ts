// What was open the last time, kept in the state directory of the user: the profile to start on, and
// the table to open again. A connection from a URL is never written there, not even its host.
import { join } from "node:path"
import type { ActiveProfile, RelationRef, ScopedRef, Services } from "../core/index.ts"
import { rowNumberIn, wholeTableSql } from "../db/linked-rows.ts"
import { notify, openObject } from "./actions.ts"
import { dialectOf } from "./engine.ts"
import type { LastSession } from "./last-session.state.ts"
import type { App } from "./panel.ts"
import { runOpened } from "./run/run.ts"
import type { AppState } from "./state.ts"

/** The file that holds the last session. */
export function lastSessionPath({ config }: Services): string {
  return join(config.directories.state, "session.json")
}

type JsonObject = Record<string, unknown>

function objectOf(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : null
}

function textOf(source: JsonObject | null, key: string): string | null {
  const value = source?.[key]
  return typeof value === "string" ? value : null
}

/** Reads the content of the file. Gives null when it is not what PostuiSQL writes. */
export function parseLastSession(text: string): LastSession | null {
  let content: unknown
  try {
    content = JSON.parse(text)
  } catch {
    return null
  }
  const root = objectOf(content)
  const profile = objectOf(root?.profile)
  const scope = textOf(profile, "scope")
  const name = textOf(profile, "name")
  if ((scope !== "repo" && scope !== "user") || name === null) {
    return null
  }
  const table = objectOf(root?.table)
  const schema = textOf(table, "schema")
  const relation = textOf(table, "name")
  return {
    profile: { scope, name },
    repository: textOf(root, "repository"),
    table: schema === null || relation === null ? null : { schema, name: relation },
  }
}

/**
 * Reads the last session, once the interface opens. A file that is missing, damaged or cannot be
 * read counts as none: it only saves a few keys, and the next connection writes it again.
 */
export async function loadLastSession({ state, services }: App): Promise<void> {
  try {
    const text = await services.files.readText(lastSessionPath(services))
    state.lastSession.last = text === null ? null : parseLastSession(text)
  } catch {
    state.lastSession.last = null
  }
}

function repositoryOf({ scope }: ScopedRef, { config }: Services): string | null {
  return scope === "repo" ? config.directories.repo : null
}

/** The profile that was used last, or null when it is not one of this directory. */
export function lastProfile({ state, services }: App): ScopedRef | null {
  const { last } = state.lastSession
  return last === null || last.repository !== repositoryOf(last.profile, services)
    ? null
    : last.profile
}

/** The table that was open when a profile was last used, or null. */
function lastTable(app: App, { scope, name }: ActiveProfile): RelationRef | null {
  const profile = lastProfile(app)
  return profile !== null && profile.scope === scope && profile.name === name
    ? (app.state.lastSession.last?.table ?? null)
    : null
}

/** Writes the last session. The user is told once when it cannot be written. */
async function save(app: App, profile: ScopedRef, table: RelationRef | null): Promise<void> {
  const { state, services } = app
  const session: LastSession = { profile, repository: repositoryOf(profile, services), table }
  state.lastSession.last = session
  try {
    const text = `${JSON.stringify(session)}\n`
    await services.files.writeText(lastSessionPath(services), text, { private: true })
  } catch (error) {
    if (!state.lastSession.reported) {
      state.lastSession.reported = true
      const reason = error instanceof Error ? error.message : String(error)
      notify(state, `PostuiSQL will not remember this session. ${reason}`, "warning")
    }
  }
}

/**
 * Remembers the profile that was just connected to. When it is the one that was used last, the
 * table that was open is opened again, with its rows. The focus stays where it is.
 */
export function rememberProfile(app: App): void {
  const { profile } = app.state
  if (profile === null || profile.scope === null) {
    return
  }
  const { scope, name } = profile
  const table = lastTable(app, profile)
  app.run(() => save(app, { scope, name }, table))
  if (table !== null) {
    app.run(() => reopen(app, table))
  }
}

/**
 * Remembers the table that is open, before its connection is left. One of another database than
 * that of the profile is not: the next session starts on the database of the profile.
 */
export function rememberTable(app: App): void {
  const { profile, open, lastSession, session } = app.state
  if (profile === null || profile.scope === null) {
    return
  }
  const database = session.connection?.target.database ?? profile.database
  if (database !== profile.database) {
    return
  }
  const { scope, name } = profile
  const table =
    open?.kind === "table"
      ? { schema: open.relation.schema, name: open.relation.name }
      : lastSession.reopening
  app.run(() => save(app, { scope, name }, table))
}

/** Whether opening a table would replace nothing, nor take the editor from under the user. */
function isUntouched({ open, report, editor, focus }: AppState): boolean {
  const { lines } = editor.vim.buffer
  const isEmpty = lines.length <= 1 && (lines[0] ?? "") === ""
  return open === null && report.opened === null && focus !== "sql" && isEmpty
}

/** Opens a table of an earlier session, if it still exists and nothing else was opened meanwhile. */
async function reopen(app: App, table: RelationRef): Promise<void> {
  const { state, services } = app
  const { connection } = state.session
  if (connection === null || !isUntouched(state)) {
    return
  }
  state.lastSession.reopening = table
  try {
    const snapshot = await services.catalog.snapshot(connection)
    const { schema, name } = table
    const exists = snapshot.relations.some((one) => one.schema === schema && one.name === name)
    if (exists && !connection.closed && isUntouched(state)) {
      // The Schema panel may not have the snapshot yet.
      const sql = wholeTableSql(table, dialectOf(state), rowNumberIn(snapshot, table))
      if (openObject(state, { kind: "table", relation: table }, `${sql};`)) {
        runOpened(app)
      }
    }
  } catch (error) {
    // Leaving the connection meanwhile is not a failure.
    if (!connection.closed) {
      throw error
    }
  } finally {
    if (!connection.closed) {
      state.lastSession.reopening = null
    }
  }
}
