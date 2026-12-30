// Draws the tables around the one in the centre, and the foreign keys between them.
import { drawBox, truncate, widthOf } from "tui"
import { type RelationRef, visible } from "../../core/index.ts"
import { relationKey } from "../../db/relations.ts"
import type { ListedColumn, RelationBox } from "../../db/relations-layout.ts"
import { type Area, put, putMessage } from "../draw.ts"
import type { PanelArea } from "../panel.ts"
import type { AppState } from "../state.ts"
import { lineCells } from "./lines.ts"
import { focusedBox, layDiagram } from "./relations.ts"

/** Tells what the sides of the diagram are. */
const legend = "references ◀ this table ◀ referenced by"

/** From that many rows, one is left empty under the title. */
const airyRows = 20

function nameOf({ schema, name }: RelationRef): string {
  return visible(`${schema}.${name}`)
}

/** Why there is no diagram. */
function reasonOf({ open, schema }: AppState): string {
  switch (schema.status) {
    case "loading":
      return "Reading the tables…"
    case "failed":
      return "The tables could not be read. Refresh the Schema panel to try again."
    case "ready": {
      const name = open?.kind === "table" ? nameOf(open.relation) : "This table"
      return `${name} was not there when the tables were read. Refresh the Schema panel to read them again.`
    }
    default:
      return "The tables linked by foreign keys will appear here."
  }
}

/** Writes a column of a table, with the marks of its keys on the right. */
function drawColumn(inside: Area, row: number, column: ListedColumn): void {
  const { theme, rect } = inside
  const marks = widthOf("pk") * 2 + 2
  const room = rect.columns - (column.primaryKey && column.foreignKey ? marks : marks / 2)
  const isKey = column.primaryKey || column.foreignKey
  put(inside, 0, row, truncate(visible(column.name), Math.max(0, isKey ? room : rect.columns)))
  if (column.foreignKey) {
    put(inside, rect.columns - 2, row, "fk", { fg: theme.focus })
  }
  if (column.primaryKey) {
    put(inside, rect.columns - (column.foreignKey ? 5 : 2), row, "pk", { fg: theme.warning })
  }
}

/** Draws a table. The one with the focus has a thick border: colour is not the only sign. */
function drawTable(area: PanelArea, box: RelationBox, isFocused: boolean): void {
  const { frame, theme, rect, focused } = area
  const place = { x: rect.x + box.x, y: rect.y + box.y, columns: box.columns, rows: box.rows }
  const strong = focused ? theme.focus : theme.text
  const inner = drawBox(frame.cells, place, {
    border: isFocused ? "heavy" : "rounded",
    style: frame.styles.style({ fg: isFocused ? strong : theme.border, bg: theme.background }),
  })
  const title = truncate(visible(box.title), box.columns - 6)
  const color = isFocused ? strong : theme.text
  put({ frame, theme, rect: place }, 2, 0, ` ${title} `, { fg: color, bold: box.distance === 0 })
  const inside: Area = {
    frame,
    theme,
    rect: { x: inner.x + 1, y: inner.y, columns: inner.columns - 2, rows: inner.rows },
  }
  for (const [row, column] of box.listed.entries()) {
    drawColumn(inside, row, column)
  }
  if (box.hiddenColumns > 0) {
    put(inside, 0, box.listed.length, `… ${box.hiddenColumns} more`, { fg: theme.muted })
  }
}

/** Writes the table in the centre and the depth, then what the sides are when there is room. */
function drawTitle(area: PanelArea, center: RelationRef, isAlone: boolean): void {
  const { state, theme, rect } = area
  const depth = ` · depth ${state.relations.depth}`
  const name = truncate(nameOf(center), Math.max(0, rect.columns - widthOf(depth)))
  const column = put(area, 0, 0, name, { bold: true })
  const end = put(area, column, 0, depth, { fg: theme.focus }) + 2
  const note = isAlone ? "no foreign keys in or out" : legend
  if (end + widthOf(note) <= rect.columns) {
    put(area, end, 0, note, { fg: theme.muted })
  }
}

/** Draws the diagram, and lays it out first when it is not the one of the last frame. */
export function drawRelations(area: PanelArea): void {
  const { frame, theme, rect, state, focused } = area
  const top = rect.rows >= airyRows ? 2 : 1
  const rows = Math.max(0, rect.rows - top)
  if (layDiagram(state, rect.columns, rows)) {
    // The border of the panel was drawn before, for the previous diagram.
    frame.redraw()
  }
  const { diagram } = state.relations
  if (diagram === null) {
    putMessage(area, reasonOf(state))
    return
  }
  const { layout, center } = diagram
  const current = focusedBox(state)
  if (current === null) {
    putMessage(area, "There is no room for the diagram. Zoom the panel or enlarge the terminal.")
    return
  }
  drawTitle(area, center, layout.boxes.length + layout.hiddenRelations.length === 1)
  const { x, y, columns } = rect
  const below: PanelArea = { frame, theme, rect: { x, y: y + top, columns, rows }, state, focused }
  const strong = focused ? theme.focus : theme.text
  for (const cell of lineCells(layout, relationKey(current.relation))) {
    put(below, cell.x, cell.y, cell.text, { fg: cell.strong ? strong : theme.muted })
  }
  for (const box of layout.boxes) {
    drawTable(below, box, relationKey(box.relation) === relationKey(current.relation))
  }
}

/** What there is no room for, as in `3 tables hidden`. */
function hiddenText(count: number, one: string, many: string): string {
  return count === 0 ? "" : ` · ${count} ${count === 1 ? one : many}`
}

/** The full name of the table with the focus, which its box can cut, and what is not drawn. */
export function relationsFooter(state: AppState): string {
  const { diagram } = state.relations
  const box = focusedBox(state)
  if (diagram === null || box === null) {
    return ""
  }
  const { hiddenRelations, hiddenForeignKeys } = diagram.layout
  return (
    nameOf(box.relation) +
    hiddenText(hiddenRelations.length, "table hidden", "tables hidden") +
    hiddenText(hiddenForeignKeys.length, "foreign key hidden", "foreign keys hidden")
  )
}
