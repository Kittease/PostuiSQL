import { widthOf } from "tui"
import type { Relation, RelationKind, RelationRef } from "../../core/index.ts"
import { focusPanel } from "../actions.ts"
import { formatCompact } from "../charts/numbers.ts"
import type { ListItem } from "../components/list.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { put, putMessage } from "../draw.ts"
import { isModified } from "../editor/editor.ts"
import { openTable } from "../open-table.ts"
import type { App, Panel, PanelArea } from "../panel.ts"
import { followConnection } from "../session.ts"
import type { AppState } from "../state.ts"
import { followSchema } from "./schema.ts"

export const place = "sidebar"
export const order = 20

/** What each kind is called, and the letter before the name of a relation of that kind. */
const kinds: Readonly<Record<RelationKind, { readonly mark: string; readonly name: string }>> = {
  table: { mark: "t", name: "table" },
  "partitioned-table": { mark: "p", name: "partitioned table" },
  "foreign-table": { mark: "f", name: "foreign table" },
  view: { mark: "v", name: "view" },
  "materialized-view": { mark: "m", name: "materialized view" },
}

function isOpen({ open }: AppState, { schema, name }: RelationRef): boolean {
  return open?.kind === "table" && open.relation.schema === schema && open.relation.name === name
}

function drawRelation(row: RowArea, state: AppState, relation: Relation): void {
  const { theme, rect } = row
  const { kind, schema, name, estimatedRows } = relation
  const count = estimatedRows === null ? "" : formatCompact(estimatedRows)
  const at = rect.columns - widthOf(count)
  const open = isOpen(state, { schema, name })
  put(row, 0, 0, kinds[kind].mark, { fg: theme.muted })
  const room = count === "" ? at - 2 : at - 3
  putLabel(row, 2, room, open ? { fg: theme.focus, bold: true } : {})
  put(row, at, 0, count, { fg: theme.muted })
}

function drawRow(row: RowArea, state: AppState): void {
  const relation = state.schema.relations[row.index] ?? null
  if (relation === null) {
    putLabel(row, 0, row.rect.columns, { bold: true })
  } else {
    drawRelation(row, state, relation)
  }
}

function draw(area: PanelArea): void {
  const { state, theme, focused } = area
  const { status, list } = state.schema
  if (status === "failed") {
    putMessage(area, "Could not be read. Refresh to try again.", { fg: theme.error })
    return
  }
  const empty = status === "loading" ? "Loading…" : "No tables yet"
  drawList(area, list, { focused, empty, drawRow: (row) => drawRow(row, state) })
}

/** The kind of the relation under the cursor, in full: its row only has a letter. */
function footer({ schema: { list, relations } }: AppState): string {
  const relation = relations[list.visible[list.cursor] ?? -1] ?? null
  return relation === null ? "" : kinds[relation.kind].name
}

function open(app: App, { id }: ListItem): void {
  const { state } = app
  const { list, relations } = state.schema
  const relation = relations[list.items.findIndex((item) => item.id === id)] ?? null
  if (relation === null) {
    return
  }
  const { schema, name } = relation
  if (isOpen(state, { schema, name }) && state.grid !== null && !isModified(state.editor)) {
    // Its rows are on the screen already.
    state.tab = "results"
    focusPanel(state, "results")
    return
  }
  app.run(() => openTable(app, { schema, name }))
}

/** Panel 2: the schemas of the database and their tables. */
export const schemaPanel: Panel = {
  id: "schema",
  name: "Schema",
  footer,
  list: ({ schema }) => schema.list,
  openItem: open,
  start: (app) => followConnection(app.state, () => followSchema(app)),
  draw,
}
