// The list of the statements run on a profile, which brings one back in the SQL panel.
import { findMatch, truncate } from "tui"
import { visible } from "../../core/index.ts"
import { focusPanel, notify, openObject } from "../actions.ts"
import { createList, currentItem, goToItem, setItems } from "../components/list.ts"
import { openSearch } from "../list.actions.ts"
import { mayReplaceStatement } from "../open-table.ts"
import type { App } from "../panel.ts"
import { closeResults } from "../run/run.ts"
import type { AppState } from "../state.ts"
import { type HistoryEntry, historyLimits, newestEntries, readEntries } from "./entries.ts"
import type { HistoryPicker, HistoryRow } from "./history.state.ts"
import { historyPath } from "./record.ts"

/** The component that has the keys while the history is open. */
export const historyComponent = "history"

/** Each statement once, as it was run last, the newest first. */
function rowsOf(entries: readonly HistoryEntry[]): readonly HistoryRow[] {
  const seen = new Set<string>()
  const rows: HistoryRow[] = []
  for (const entry of entries.toReversed()) {
    const line = visible(entry.sql.replace(/\s+/g, " ").trim())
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
    const text = await services.files.readText(historyPath(services, { scope, name }))
    const rows = rowsOf(newestEntries(readEntries(text ?? ""), historyLimits))
    if (rows.length === 0) {
      notify(state, `No statement was run on ${name} yet.`)
      return
    }
    if (state.dialogs.length > 0 || state.searching !== null) {
      // Something else took the keys while the file was read.
      return
    }
    const picker: HistoryPicker = { profile: name, rows, list: createList(), pattern: "" }
    filter(picker, "")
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

/** Closes the history, and puts the statement under the cursor in the SQL panel. */
export function loadPicked(app: App): void {
  const { state } = app
  const { picker } = state.history
  const row = picker === null ? null : pickedRow(picker)
  if (row === null) {
    return
  }
  closeHistory(state)
  app.run(() => openScratch(app, row.entry.sql))
}

/** Opens a text in place of what is open, unless the user keeps the statement they typed. */
async function openScratch(app: App, sql: string): Promise<void> {
  const { state } = app
  if (!(await mayReplaceStatement(app, "a past statement"))) {
    return
  }
  closeResults(app)
  openObject(state, { kind: "query", title: "scratch" }, sql)
  focusPanel(state, "sql")
}
