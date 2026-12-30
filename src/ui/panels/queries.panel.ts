import { widthOf } from "tui"
import { bufferOf, contentOf } from "../buffers/buffers.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { put, putMessage } from "../draw.ts"
import { isModified } from "../editor/editor.ts"
import type { Panel, PanelArea } from "../panel.ts"
import { loadQueries } from "../queries/files.ts"
import { openEntry } from "../queries/open.ts"
import type { QueryEntry } from "../queries/queries.state.ts"
import { currentEntry, entryOf } from "../queries/tree.ts"
import type { AppState } from "../state.ts"

export const place = "sidebar"
export const order = 40

/** Before the name of a snippet and of a report. */
const marks = { snippet: "◇", report: "▦" } as const

/** Whether panels 5 and 6 show it. */
function isOpen({ open, report }: AppState, { kind, scope, name }: QueryEntry): boolean {
  const { opened } = report
  if (kind === "report" || opened !== null) {
    return kind === "report" && opened?.scope === scope && opened.name === name
  }
  return open?.kind === "snippet" && open.scope === scope && open.name === name
}

/** Whether a buffer has changes of that snippet that are not in its file. */
function isTyped(state: AppState, { kind, scope, name }: QueryEntry): boolean {
  const buffer = kind === "snippet" ? bufferOf(state, { kind: "snippet", scope, name }) : null
  return buffer !== null && isModified(contentOf(state, buffer).editor)
}

function drawEntry(row: RowArea, state: AppState): void {
  const { theme, rect, index } = row
  const entry = state.queries.entries[index] ?? null
  if (entry === null || entry.kind === "folder") {
    putLabel(row, 0, rect.columns, { bold: true })
    return
  }
  const typed = isTyped(state, entry) ? "[+]" : ""
  const hides = entry.hidesOther ? "+yours" : ""
  const note = [typed, hides].filter((text) => text !== "").join(" ")
  const at = rect.columns - widthOf(note)
  put(row, 0, 0, marks[entry.kind], { fg: theme.muted })
  const room = note === "" ? at - 2 : at - 3
  putLabel(row, 2, room, isOpen(state, entry) ? { fg: theme.focus, bold: true } : {})
  put(row, at, 0, note, { fg: theme.muted })
}

function draw(area: PanelArea): void {
  const { state, theme, focused } = area
  const { status, list } = state.queries
  if (status === "failed") {
    putMessage(area, "Could not be read", { fg: theme.error })
    return
  }
  const empty = status === "loading" ? "Loading…" : "No queries yet"
  drawList(area, list, { focused, empty, drawRow: (row) => drawEntry(row, state) })
}

/** What the row under the cursor is, in full: it only has a mark. */
function footer(state: AppState): string {
  const entry = currentEntry(state)
  if (entry === null || entry.kind === "folder") {
    return ""
  }
  return entry.hidesOther ? `hides your ${entry.kind}` : entry.kind
}

/** Panel 4: the snippets and reports of both scopes. */
export const queriesPanel: Panel = {
  id: "queries",
  name: "Queries & reports",
  footer,
  list: ({ queries }) => queries.list,
  openItem: (app, item) => {
    const entry = entryOf(app.state, item)
    if (entry !== null) {
      app.run(() => openEntry(app, entry))
    }
  },
  start: (app) => app.run(() => loadQueries(app)),
  draw,
}
