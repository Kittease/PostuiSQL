// The list of the statements run on a profile, which brings one back in the SQL panel.
import { findMatch, truncate } from "tui"
import { visible } from "../../core/index.ts"
import { focusPanel, notify, openObject } from "../actions.ts"
import { confirm } from "../components/dialog.ts"
import { createList, currentItem, goToItem, setItems } from "../components/list.ts"
import { copyText } from "../copy/text.ts"
import { plural } from "../copy/writer.ts"
import { openSearch } from "../list.actions.ts"
import type { App } from "../panel.ts"
import { sentence } from "../session.ts"
import type { AppState } from "../state.ts"
import { type HistoryEntry, historyLimits, lineOf, newestEntries, readEntries } from "./entries.ts"
import type { HistoryPicker, HistoryRow } from "./history.state.ts"
import { clearStatements, forgetStatement, historyPath } from "./record.ts"

/** The component that has the keys while the history is open. */
export const historyComponent = "history"

/** Each statement once, as it was run last, the newest first. */
function rowsOf(entries: readonly HistoryEntry[]): readonly HistoryRow[] {
  const seen = new Set<string>()
  const rows: HistoryRow[] = []
  for (const entry of entries.toReversed()) {
    const line = lineOf(entry)
    if (!seen.has(line)) {
      seen.add(line)
      rows.push({ entry, line })
    }
  }
  return rows
}

/** Enough for the widest screen: a statement can be much longer. */
const labelColumns = 400

/** Shows the statements that contain `pattern`, starting on the newest. */
function filter(picker: HistoryPicker, pattern: string): void {
  const { list, rows } = picker
  picker.pattern = pattern
  const items = []
  for (const [index, { line }] of rows.entries()) {
    if (pattern === "" || findMatch(line, pattern) >= 0) {
      const label = truncate(line.slice(0, 2 * labelColumns), labelColumns)
      items.push({ id: String(index), label, kind: "item" as const, depth: 0 })
    }
  }
  setItems(list, items)
  // The list only highlights it: the rows that do not match are not there.
  list.search = { pattern, origin: null, missed: false }
  goToItem(list, 1)
}

/** Opens the history of the profile that is connected. */
export function openHistory(app: App): void {
  const { state, services } = app
  const { profile } = state
  if (profile === null) {
    notify(
      state,
      "Each profile has its own history. Press Enter on a profile to connect, then try again.",
      "warning",
    )
    return
  }
  const { scope, name } = profile
  if (scope === null) {
    notify(
      state,
      "A connection from a URL has no history. Connect with a saved profile to have one.",
      "warning",
    )
    return
  }
  app.run(async () => {
    const path = historyPath(services, { scope, name })
    const text = await services.files.readText(path)
    const rows = rowsOf(newestEntries(readEntries(text ?? ""), historyLimits))
    if (rows.length === 0) {
      notify(state, `No statement was run on ${name} yet.`)
      return
    }
    if (state.dialogs.length > 0 || state.searching !== null) {
      // Something else took the keys while the file was read.
      return
    }
    const picker: HistoryPicker = { profile: name, path, rows, list: createList(), pattern: "" }
    filter(picker, "")
    show(state, picker)
  })
}

/** Shows statements over the panels, and gives them the keys. */
function show(state: AppState, picker: HistoryPicker): void {
  state.history.picker = picker
  const close = () => {
    state.history.picker = null
  }
  openSearch(state, {
    pattern: () => picker.pattern,
    type: (pattern) => filter(picker, pattern),
    accept: () => {
      close()
      return null
    },
    cancel: close,
    component: historyComponent,
  })
}

/** Closes the history without taking anything from it. */
export function closeHistory(state: AppState): void {
  state.history.picker = null
  state.searching = null
}

/** The statement under the cursor, or null when none matches. */
export function pickedRow({ list, rows }: HistoryPicker): HistoryRow | null {
  const id = currentItem(list)?.id
  return id === undefined ? null : (rows.at(Number(id)) ?? null)
}

/** Closes the history, and opens the statement under the cursor in a buffer of its own. */
export function loadPicked(app: App): void {
  const { state } = app
  const { picker } = state.history
  const row = picker === null ? null : pickedRow(picker)
  if (row === null) {
    return
  }
  closeHistory(state)
  openObject(state, { kind: "query", title: "scratch" }, row.entry.sql)
  focusPanel(state, "sql")
}

/** Copies the statement under the cursor as it was written. The history stays open. */
export function copyPicked(app: App): void {
  const { picker } = app.state.history
  const row = picker === null ? null : pickedRow(picker)
  if (row !== null) {
    app.run(() => copyText(app, "statement", row.entry.sql))
  }
}

/**
 * Deletes the statement under the cursor from the file, every time that it was run. The cursor goes
 * to the one below.
 */
export function deletePicked(app: App): void {
  const { state, services } = app
  const { picker } = state.history
  const row = picker === null ? null : pickedRow(picker)
  if (picker === null || row === null) {
    return
  }
  const { line } = row
  app.run(async () => {
    try {
      await forgetStatement(services, picker.path, line)
    } catch (error) {
      throw new Error(`The statement was not deleted. ${sentence(error)}`)
    }
    const { list } = picker
    const { cursor } = list
    picker.rows = picker.rows.filter((other) => other.line !== line)
    filter(picker, picker.pattern)
    goToItem(list, cursor + 1)
    if (picker.rows.length === 0 && state.history.picker?.path === picker.path) {
      closeHistory(state)
    }
    notify(state, `The statement is deleted from the history of ${visible(picker.profile)}.`)
  })
}

/** Deletes every statement of the history that is open, once the user agrees. */
export function clearHistory(app: App): void {
  const { state, services } = app
  const { picker } = state.history
  if (picker === null) {
    return
  }
  const { path, rows, pattern } = picker
  const profile = visible(picker.profile)
  const hidden = pattern === "" ? "" : ", also those that the filter hides"
  app.run(async () => {
    // The question takes the keys, which closes the history.
    const accepted = await confirm(app, {
      title: `Clear the history of ${profile}`,
      message: `Its ${plural(rows.length, "statement")} will be deleted from this computer${hidden}. This cannot be undone.`,
      yes: "Delete all",
      danger: true,
    })
    if (!accepted) {
      reopen(app, picker)
      return
    }
    try {
      await clearStatements(services, path)
    } catch (error) {
      reopen(app, picker)
      throw new Error(`The history was not cleared. ${sentence(error)}`)
    }
    notify(state, `The history of ${profile} is cleared.`, "success")
  })
}

/** Shows the history again as it was, unless the connection changed or something has the keys. */
function reopen({ state, services }: App, picker: HistoryPicker): void {
  const { profile, dialogs, searching } = state
  if (profile === null || dialogs.length > 0 || searching !== null) {
    return
  }
  const { scope, name } = profile
  if (scope !== null && historyPath(services, { scope, name }) === picker.path) {
    show(state, picker)
  }
}
