import type { Color } from "tui"
import type { Change } from "../../core/index.ts"
import { guardQueue } from "../change.actions.ts"
import { changesFromCursor, changesList } from "../changes.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { put } from "../draw.ts"
import type { Panel, PanelArea } from "../panel.ts"
import { goToChangedRow } from "../queued-rows.ts"
import type { AppState } from "../state.ts"
import type { Theme } from "../theme.ts"

export const place = "sidebar"
export const order = 30

/** The marks of the rows of the grid: they differ by their sign too, never by colour alone. */
function markOf(kind: Change["kind"], theme: Theme): { sign: string; color: Color } {
  return kind === "insert"
    ? { sign: "+", color: theme.added }
    : kind === "delete"
      ? { sign: "-", color: theme.removed }
      : { sign: "~", color: theme.changed }
}

function drawChange(row: RowArea, { changes }: AppState): void {
  const change = changes.items[row.index] ?? null
  if (change !== null) {
    const { sign, color } = markOf(change.kind, row.theme)
    put(row, 0, 0, sign, { fg: color, bold: true })
    putLabel(row, 2, row.rect.columns - 2)
  }
}

function draw(area: PanelArea): void {
  const { state, focused } = area
  drawList(area, changesList(state), {
    focused,
    empty: "Nothing queued",
    drawRow: (row) => drawChange(row, state),
  })
}

/** Panel 3: the changes waiting to be applied, in every table. */
export const changesPanel: Panel = {
  id: "changes",
  name: "Changes",
  title: ({ queue }) =>
    queue.changes.length === 0 ? "Changes" : `Changes (${queue.changes.length})`,
  list: changesList,
  openItem: (app) => {
    const change = changesFromCursor(app.state, 1).at(0)
    if (change !== undefined) {
      goToChangedRow(app, change)
    }
  },
  start: guardQueue,
  draw,
}
