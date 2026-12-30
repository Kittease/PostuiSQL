// The queued changes as the Changes panel lists them: grouped by table, each one on a line.
import type { Color } from "tui"
import { type Change, type NewValue, type Relation, type Value, visible } from "../core/index.ts"
import { type ListItem, type ListState, setItems } from "./components/list.ts"
import { clustersOf } from "./editor/graphemes.ts"
import type { ChangesState } from "./panels/changes.state.ts"
import { summarizeByTable } from "./queue/projection.ts"
import { missingColumns } from "./queue/required.ts"
import type { AppState } from "./state.ts"
import type { Theme } from "./theme.ts"

/** The characters shown of a value, so that a long one does not hide those after it. */
const shownCharacters = 40

/** Starts the line of a new row that the server would refuse. */
export const missingSign = "!"

/** Enough to have that many characters, without reading a long value to its end. */
const readUnits = 400

function onOneLine(text: string): string {
  const clusters = clustersOf(text.slice(0, readUnits).replace(/\p{Cc}/gu, " "))
  return clusters.length > shownCharacters
    ? `${clusters.slice(0, shownCharacters - 1).join("")}…`
    : clusters.join("")
}

function writeValue(value: Value): string {
  return value === null ? "NULL" : value === "" ? "''" : onOneLine(value)
}

function writeNewValue(to: NewValue): string {
  return to.kind === "default" ? "DEFAULT" : writeValue(to.value)
}

/** Writes how many changes there are: `1 change`, `3 changes`. */
export function countChanges(count: number): string {
  return count === 1 ? "1 change" : `${count} changes`
}

/** The marks of the rows of the grid: they differ by their sign too, never by colour alone. */
export function markOf(kind: Change["kind"], theme: Theme): { sign: string; color: Color } {
  return kind === "insert"
    ? { sign: "+", color: theme.added }
    : kind === "delete"
      ? { sign: "-", color: theme.removed }
      : { sign: "~", color: theme.changed }
}

/** Names the row of a change in its table: `#42`, or `new row`. */
export function rowName(change: Change): string {
  return change.kind === "insert"
    ? "new row"
    : `#${change.key.map(({ value }) => writeValue(value)).join(",")}`
}

/**
 * Says what a change does to its row, on one line: `#42 status: paid → refunded`. `missing` are the
 * columns that a new row still needs: `! new row needs total · status: paid`.
 */
export function describeChange(change: Change, missing: readonly string[] = []): string {
  const row =
    missing.length === 0
      ? rowName(change)
      : `${missingSign} ${rowName(change)} needs ${missing.map(visible).join(", ")}`
  if (change.kind === "delete") {
    return row
  }
  const cells =
    change.kind === "insert"
      ? change.values.map(({ column, to }) => `${column}: ${writeNewValue(to)}`)
      : change.edits.map(
          ({ column, from, to }) => `${column}: ${writeValue(from)} → ${writeNewValue(to)}`,
        )
  return cells.length === 0 ? row : `${row}${missing.length === 0 ? "" : " ·"} ${cells.join(", ")}`
}

/** Shows the changes in the list: each table that has some, followed by them. */
function fillList(
  state: ChangesState,
  changes: readonly Change[],
  relations: readonly Relation[],
): void {
  const items: ListItem[] = []
  const shown: (Change | null)[] = []
  for (const { relation, changes: queued } of summarizeByTable(changes)) {
    const { schema, name } = relation
    const id = JSON.stringify([schema, name])
    items.push({ id, label: `${schema}.${name}`, kind: "header", depth: 0 })
    shown.push(null)
    for (const change of queued) {
      const missing = change.kind === "insert" ? missingColumns(change, relations) : []
      const label = describeChange(change, missing)
      items.push({ id: change.id, label, kind: "item", depth: 0 })
      shown.push(change)
    }
  }
  state.items = shown
  setItems(state.list, items)
}

/**
 * The list of the queued changes. It follows the queue by itself: whatever modifies the queue has
 * nothing to tell the panel.
 */
export function changesList({ queue, changes, schema }: AppState): ListState {
  // The tables tell what a new row still needs, and can be read after it was queued.
  const catalog = schema.reads * 2 + (schema.reading ? 1 : 0)
  if (changes.revision !== queue.revision || changes.catalog !== catalog) {
    changes.revision = queue.revision
    changes.catalog = catalog
    fillList(changes, queue.changes, schema.snapshot?.relations ?? [])
  }
  return changes.list
}

/** The changes from the cursor of the list down, at most that many. */
export function changesFromCursor(state: AppState, count: number): Change[] {
  const { cursor, visible } = changesList(state)
  const found: Change[] = []
  for (let row = cursor; row >= 0 && row < visible.length && found.length < count; row++) {
    const change = state.changes.items[visible[row] ?? 0] ?? null
    if (change !== null) {
      found.push(change)
    }
  }
  return found
}
