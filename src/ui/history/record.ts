// Writes the statements that were run in the state directory of the user, one file for each profile.
import { join } from "node:path"
import { type ScopedRef, type Services, visible } from "../../core/index.ts"
import { hasPassword } from "../../sql/password.ts"
import { notify } from "../actions.ts"
import { dialectOf } from "../engine.ts"
import type { App } from "../panel.ts"
import {
  type HistoryEntry,
  historyFileName,
  historyLimits,
  lineOf,
  longestStatement,
  newestEntries,
  readEntries,
  writeEntry,
} from "./entries.ts"

/** The file with the history of a profile, always in the user scope. */
export function historyPath({ config }: Services, profile: ScopedRef): string {
  const { state, repo } = config.directories
  return join(state, "history", historyFileName(profile, repo))
}

/** How much a file can grow before its size is checked again. */
const checkAfter = { statements: 100, characters: 100_000 }

/** Drops the oldest statements of a file that has too many. */
async function trim({ files }: Services, path: string): Promise<void> {
  await files.changeText(
    path,
    (text) => {
      const entries = readEntries(text)
      const kept = newestEntries(entries, historyLimits)
      return kept.length < entries.length ? kept.map(writeEntry).join("") : null
    },
    { private: true },
  )
}

/** Deletes every run of a statement, given as `lineOf` writes it. The others stay. */
export async function forgetStatement(
  { files }: Services,
  path: string,
  line: string,
): Promise<void> {
  await files.changeText(
    path,
    (text) =>
      readEntries(text)
        .filter((entry) => lineOf(entry) !== line)
        .map(writeEntry)
        .join(""),
    { private: true },
  )
}

/**
 * Deletes every statement that a file has now. The file stays, empty: another PostuiSQL can be
 * adding to it, and what it adds next is kept.
 */
export async function clearStatements({ files }: Services, path: string): Promise<void> {
  await files.changeText(path, () => "", { private: true })
}

/**
 * Adds a statement to the history of the profile that is connected. A connection from a URL has no
 * profile, and nothing of it is written. It never rejects: the user is
 * told once when the history cannot be written, and the statement was run all the same.
 */
export async function recordStatement(app: App, entry: HistoryEntry): Promise<void> {
  const { state, services } = app
  const { history, profile } = state
  const { sql } = entry
  if (profile === null || sql.length > longestStatement || hasPassword(sql, dialectOf(state))) {
    return
  }
  const { scope, name } = profile
  if (scope === null) {
    return
  }
  const path = historyPath(services, { scope, name })
  try {
    await services.files.appendText(path, writeEntry(entry), { private: true })
    const growth = history.growth?.path === path ? history.growth : null
    if (growth !== null) {
      growth.statements++
      growth.characters += sql.length
    }
    if (
      growth === null ||
      growth.statements >= checkAfter.statements ||
      growth.characters >= checkAfter.characters
    ) {
      await trim(services, path)
      history.growth = { path, statements: 0, characters: 0 }
    }
  } catch (error) {
    if (!history.reported) {
      history.reported = true
      const reason = error instanceof Error ? error.message : String(error)
      notify(state, `The history of ${name} is not saved. ${visible(reason)}`, "warning")
    }
  }
}
