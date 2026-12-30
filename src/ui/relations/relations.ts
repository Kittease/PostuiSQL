// The diagram of the Relations tab: what it shows, and the box that has the focus.
import type { CatalogSnapshot, RelationRef } from "../../core/index.ts"
import { relationGraph, relationKey } from "../../db/relations.ts"
import { layoutRelations, type RelationBox } from "../../db/relations-layout.ts"
import type { Direction } from "../actions.ts"
import { focusPanel, notify, showTab } from "../actions.ts"
import { isModified } from "../editor/editor.ts"
import { openTable } from "../open-table.ts"
import type { App } from "../panel.ts"
import type { AppState } from "../state.ts"

/** The name of the diagram in the contexts of the keymap. */
export const relationsComponent = "relations"

/** Starts again from the open table when it is no longer the one the tab was about. */
export function followOpenTable({ open, relations }: AppState): void {
  const key = open?.kind === "table" ? relationKey(open.relation) : ""
  if (key !== relations.open) {
    relations.open = key
    relations.center = null
    relations.depth = 1
    relations.focused = ""
    relations.diagram = null
  }
}

/** The table to put in the middle: the one chosen, as long as it exists, or the open one. */
function centerOf({ open, relations }: AppState, snapshot: CatalogSnapshot): RelationRef | null {
  const { center } = relations
  if (center !== null && relationGraph(snapshot, center, 0) !== null) {
    return center
  }
  return open?.kind === "table" ? open.relation : null
}

/**
 * Lays the diagram out for an area, unless it is the one of the last call. Returns whether it
 * changed. The focus goes back to the centre when its box is no longer there.
 */
export function layDiagram(state: AppState, columns: number, rows: number): boolean {
  followOpenTable(state)
  const { schema, relations } = state
  const { snapshot, reads, reading } = schema
  const center = snapshot === null ? null : centerOf(state, snapshot)
  if (snapshot === null || center === null) {
    const changed = relations.diagram !== null
    relations.diagram = null
    return changed
  }
  // The number of the read stands for the snapshot, which is replaced when the read ends.
  const size = `${columns}x${rows}`
  const input = `${reads} ${reading} ${size} ${relations.depth} ${relationKey(center)}`
  if (relations.diagram?.input === input) {
    return false
  }
  const graph = relationGraph(snapshot, center, relations.depth)
  if (graph === null) {
    const changed = relations.diagram !== null
    relations.diagram = null
    return changed
  }
  const layout = layoutRelations(graph, { columns, rows })
  relations.diagram = { input, center: { schema: center.schema, name: center.name }, layout }
  if (!layout.boxes.some((box) => relationKey(box.relation) === relations.focused)) {
    relations.focused = ""
  }
  return true
}

/** The box with the focus, or null when there is no diagram. */
export function focusedBox({ relations }: AppState): RelationBox | null {
  const boxes = relations.diagram?.layout.boxes ?? []
  const focused = boxes.find((box) => relationKey(box.relation) === relations.focused)
  return focused ?? boxes.at(0) ?? null
}

/** The row in the middle of a box, twice, to stay a whole number. */
function middleOf(box: RelationBox): number {
  return 2 * box.y + box.rows
}

/** The box on one side of another: the closest in height among those of the next column. */
function neighbourOf(
  boxes: readonly RelationBox[],
  from: RelationBox,
  direction: Direction,
): RelationBox | null {
  const middle = middleOf(from)
  const sideways = direction === "h" || direction === "l"
  const sign = direction === "h" || direction === "k" ? -1 : 1
  const beyond = boxes.filter((box) =>
    sideways
      ? sign * (box.level - from.level) > 0
      : box.level === from.level && sign * (box.y - from.y) > 0,
  )
  const nearest = Math.min(...beyond.map((box) => Math.abs(box.level - from.level)))
  let found: RelationBox | null = null
  for (const box of beyond) {
    if (Math.abs(box.level - from.level) !== nearest) {
      continue
    }
    if (found === null || Math.abs(middleOf(box) - middle) < Math.abs(middleOf(found) - middle)) {
      found = box
    }
  }
  return found
}

/** Moves the focus to the box on that side, as many times as asked, and not past the last one. */
export function moveFocus(state: AppState, direction: Direction, count: number): void {
  const boxes = state.relations.diagram?.layout.boxes ?? []
  let box = focusedBox(state)
  for (let left = count; left > 0 && box !== null; left--) {
    const next = neighbourOf(boxes, box, direction)
    if (next === null) {
      break
    }
    box = next
  }
  if (box !== null) {
    state.relations.focused = relationKey(box.relation)
  }
}

/** Puts the table with the focus in the centre. What is open stays open. */
export function centerFocused(state: AppState): void {
  const box = focusedBox(state)
  if (box !== null) {
    const { schema, name } = box.relation
    state.relations.center = { schema, name }
    state.relations.focused = relationKey(box.relation)
  }
}

/** Shows tables that are farther from the centre, or fewer of them when `step` is negative. */
export function changeDepth(state: AppState, step: number): void {
  const { schema, relations } = state
  const { diagram, depth } = relations
  if (schema.snapshot === null || diagram === null) {
    return
  }
  if (step < 0) {
    if (depth === 1) {
      notify(state, "The depth is already 1.")
    }
    relations.depth = Math.max(1, depth + step)
    return
  }
  // The last table is the farthest one.
  const graph = relationGraph(schema.snapshot, diagram.center, depth + step)
  const farthest = graph?.nodes.at(-1)?.distance ?? 0
  if (farthest > depth) {
    relations.depth = farthest
  } else {
    notify(state, "There is no table further away.")
  }
}

/** Opens the table with the focus, or shows its rows when they are there already. */
export function openFocused(app: App): void {
  const { state } = app
  const box = focusedBox(state)
  if (box === null) {
    return
  }
  const { schema, name } = box.relation
  const relation: RelationRef = { schema, name }
  const isOpen = relationKey(relation) === state.relations.open
  if (isOpen && state.grid !== null && !isModified(state.editor)) {
    showTab(state, "results")
    focusPanel(state, "results")
  } else {
    app.run(() => openTable(app, relation))
  }
}
