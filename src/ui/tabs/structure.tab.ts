import { notify } from "../actions.ts"
import type { ListItem } from "../components/list.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { Detail } from "../detail/detail.ts"
import { drawRows } from "../detail/draw.ts"
import { putMessage } from "../draw.ts"
import { columnOf } from "../grid/columns.ts"
import { openTable } from "../open-table.ts"
import type { App, PanelArea, PanelMouse, ResultsTab } from "../panel.ts"
import type { AppState } from "../state.ts"
import { cellGap } from "../structure/sections.ts"
import { ddlComponent, resultFields, showsDdl, structureComponent } from "../structure/structure.ts"

export const order = 20

/** Draws the cells of a row under the titles of its section. The last one takes what is left. */
function drawRow(area: RowArea, { structure }: AppState): void {
  const row = structure.rows[area.index] ?? null
  if (row === null) {
    return
  }
  const { frame, theme, rect, item, index, pattern } = area
  let at = 0
  for (const [place, { tone, width }] of row.columns.entries()) {
    const label = row.cells[place] ?? ""
    const cell: ListItem = { id: item.id, label, kind: item.kind, depth: item.depth }
    const room = rect.columns - at
    const columns = place === row.columns.length - 1 ? room : Math.min(width, room)
    putLabel({ frame, theme, rect, item: cell, index, pattern }, at, columns, { fg: theme[tone] })
    at += width + cellGap
  }
}

function drawDdl(area: PanelArea): void {
  const { frame, theme, rect } = area
  const { ddl, ddlError } = area.state.structure
  if (ddl === null) {
    const failed = ddlError !== ""
    const message = failed ? `The DDL could not be read. ${ddlError}` : "Loading…"
    putMessage(area, message, { fg: failed ? theme.error : theme.muted })
    return
  }
  const before = ddl.position
  drawRows(area, ddl.show(rect.columns, rect.rows).rows, theme.background)
  if (ddl.position !== before) {
    // The border is drawn before: it did not know what is in view.
    frame.redraw()
  }
}

function draw(area: PanelArea): void {
  const { state, theme, focused } = area
  const { status, error, list } = state.structure
  if (showsDdl(state)) {
    drawDdl(area)
  } else if (status === "failed") {
    const message = `The structure could not be read. ${error} Refresh to try again.`
    putMessage(area, message, { fg: theme.error })
  } else {
    const connected = state.session.connection !== null
    const empty = connected ? "Loading…" : "Connect to a profile to see how the table is made."
    drawList(area, list, { focused, empty, drawRow: (row) => drawRow(row, state) })
  }
}

function footer(state: AppState): string {
  const { ddl, summary } = state.structure
  if (!showsDdl(state)) {
    return summary
  }
  const position = ddl?.position ?? ""
  return position === "" ? "DDL" : `DDL · ${position}`
}

/** Opens the table at the other end of the foreign key under the cursor, or all of the policy. */
function openItem(app: App, { id }: ListItem): void {
  const { state } = app
  const { list, rows } = state.structure
  const row = rows[list.items.findIndex((item) => item.id === id)] ?? null
  const whole = row?.whole ?? null
  if (whole !== null) {
    const column = columnOf(whole.title, "text", { primary: false, foreign: false })
    state.detail = new Detail(column, whole.text)
    return
  }
  const target = row?.target ?? null
  if (target === null) {
    notify(state, "Only a foreign key leads to another table.")
    return
  }
  const { schema, name } = target
  openTable(app, { schema, name })
}

/** The mouse on the SQL of the table, which has no cursor. The list needs none. */
const ddlMouse: PanelMouse = {
  click: () => null,
  scroll: ({ state }, distance) => state.structure.ddl?.scroll.scroll(distance),
}

/** How the open table is made, or the columns of a query. */
export const structureTab: ResultsTab = {
  id: "structure",
  title: "Structure",
  appliesTo: (open, state) => open?.kind === "table" || resultFields(state).length > 0,
  footer,
  component: (state) =>
    state.structure.status === "empty" ? null : showsDdl(state) ? ddlComponent : structureComponent,
  list: (state) =>
    state.structure.status === "empty" || showsDdl(state) ? null : state.structure.list,
  openItem,
  mouse: (state) => (showsDdl(state) ? ddlMouse : null),
  draw,
}
