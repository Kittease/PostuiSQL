// Places the panels of a layout on the screen, by the rules of "Sizes" in docs/spec.md.
import type { Rect } from "tui"
import type { PanelLayout, PartSize } from "../core/index.ts"
import { panelIds } from "./panel-ids.ts"
import type { PanelId, SidebarPanelId } from "./state.ts"

/** A panel on the screen, border included. */
export interface PlacedPanel {
  readonly id: PanelId
  readonly rect: Rect
}

/** What the places depend on, besides the layout and the room. */
export interface PlaceInput {
  /** The list to open in a column that has no room for all of them. */
  readonly expanded: SidebarPanelId
  /** The panels that are not on the screen, besides those that the layout hides. */
  readonly hidden: readonly PanelId[]
  /** How many rows the content of a panel would fill, or 0 when it does not say. */
  readonly contentRows: (id: PanelId) => number
}

/** The rows a border takes, above and below the content. */
export const border = 2

/** The number of a panel, which its border shows. */
export function numberOf(id: PanelId): number {
  return panelIds.indexOf(id) + 1
}

/** The least width of a panel, and that of Results: what they have on the smallest screen. */
const leastColumns = 26
const leastResultsColumns = 34

/** The least height of a list, which is also that of a closed one, of SQL and of Results. */
const leastListRows = border + 1
const leastSqlRows = 5
const leastResultsRows = 7

/** A column with less than that for each of its parts opens one of its lists only. */
const roomyRows = 8

/** Which panel takes what the others leave, the first that is there. */
const restOrder: readonly PanelId[] = ["results", "sql", "schema", "queries", "changes", "profiles"]

/** A part that has a panel on the screen. */
interface ShownPart {
  readonly layout: PanelLayout
  /** Its panels that are on the screen. */
  readonly ids: readonly PanelId[]
  /** The least columns it needs in a row, or rows in a column. */
  readonly least: number
}

function isList(id: PanelId): boolean {
  return id !== "sql" && id !== "results"
}

/** The panels of a part that are on the screen, in the order of the layout. */
export function shownIn(layout: PanelLayout, hidden: readonly PanelId[]): PanelId[] {
  if (layout.kind !== "panel") {
    return layout.parts.flatMap((part) => shownIn(part, hidden))
  }
  const id = panelIds[layout.panel - 1]
  return id === undefined || layout.hidden || hidden.includes(id) ? [] : [id]
}

function leastOfPanel(id: PanelId, along: "row" | "column"): number {
  if (along === "row") {
    return id === "results" ? leastResultsColumns : leastColumns
  }
  return id === "results" ? leastResultsRows : id === "sql" ? leastSqlRows : leastListRows
}

/**
 * The least columns that a layout needs, or the least rows: `along` a row, or along a column. What
 * is hidden needs none.
 */
export function leastOf(
  layout: PanelLayout,
  along: "row" | "column",
  hidden: readonly PanelId[],
): number {
  if (layout.kind === "panel") {
    const id = shownIn(layout, hidden)[0]
    return id === undefined ? 0 : leastOfPanel(id, along)
  }
  return layout.parts.reduce((sum, part) => {
    const least = leastOf(part, along, hidden)
    return layout.kind === along ? sum + least : Math.max(sum, least)
  }, 0)
}

function cellsOf({ amount, unit }: PartSize, total: number): number {
  return unit === "cells" ? amount : Math.floor((total * amount) / 100)
}

/** The panel that a part is, or null for a row or a column. */
function panelOf({ layout, ids }: ShownPart): PanelId | null {
  return layout.kind === "panel" ? (ids[0] ?? null) : null
}

/** The width of a part of a row of that many columns, or null for a share of what is left. */
function columnsOf(part: ShownPart, parts: readonly ShownPart[], total: number): number | null {
  if (part.layout.size !== null) {
    return cellsOf(part.layout.size, total)
  }
  const isBesideMain = parts.some(({ ids }) => !ids.every(isList))
  return isBesideMain && part.ids.every(isList) ? (total >= 120 ? 34 : total >= 96 ? 30 : 26) : null
}

/** The height of a part of a column of that many rows, or null for a share of what is left. */
function rowsOf(
  part: ShownPart,
  parts: readonly ShownPart[],
  total: number,
  { contentRows }: PlaceInput,
): number | null {
  if (part.layout.size !== null) {
    return cellsOf(part.layout.size, total)
  }
  const id = panelOf(part)
  if (id === "sql" && parts.some(({ ids }) => ids.includes("results"))) {
    return Math.min(Math.max(8, border + contentRows("sql")), Math.floor(total * 0.4))
  }
  if (id === "profiles") {
    return Math.min(border + Math.max(1, contentRows("profiles")), total >> 2)
  }
  return null
}

/** The list that is open in a column that has no room for all of them, or null when it has. */
function openList(
  parts: readonly ShownPart[],
  total: number,
  expanded: SidebarPanelId,
): PanelId | null {
  const lists = parts.flatMap((part) => {
    const id = panelOf(part)
    return id !== null && isList(id) ? [id] : []
  })
  if (lists.length < 2 || total >= roomyRows * parts.length) {
    return null
  }
  return lists.find((id) => id === expanded) ?? lists[0] ?? null
}

/** The index of the part that takes what the others leave: one without a size, if there is any. */
function restOf(parts: readonly ShownPart[], closed: readonly boolean[]): number {
  const open = parts.map((_, index) => closed[index] !== true)
  const free = parts.map(({ layout }, index) => open[index] === true && layout.size === null)
  const candidates = free.includes(true) ? free : open
  for (const id of restOrder) {
    const index = parts.findIndex(({ ids }, at) => candidates[at] === true && ids.includes(id))
    if (index >= 0) {
      return index
    }
  }
  return 0
}

/**
 * Shares cells between parts by weight. A part whose share is under its least size gets that size,
 * and the others share the rest. What rounding leaves goes to Results, or else to the last part.
 */
function share(
  lengths: number[],
  parts: readonly ShownPart[],
  sharing: readonly number[],
  weights: readonly number[],
  cells: number,
): void {
  const weight = sharing.reduce((sum, index) => sum + (weights[index] ?? 1), 0)
  const shareOf = (index: number) => Math.floor((cells * (weights[index] ?? 1)) / weight)
  const leastAt = (index: number) => parts[index]?.least ?? 0
  const short = sharing.filter((index) => shareOf(index) < leastAt(index))
  if (short.length > 0 && short.length < sharing.length) {
    let left = cells
    for (const index of short) {
      lengths[index] = leastAt(index)
      left -= leastAt(index)
    }
    const others = sharing.filter((index) => !short.includes(index))
    share(lengths, parts, others, weights, left)
    return
  }
  let left = cells
  for (const index of sharing) {
    lengths[index] = shareOf(index)
    left -= shareOf(index)
  }
  const last =
    sharing.find((index) => parts[index]?.ids.includes("results") === true) ??
    sharing[sharing.length - 1]
  if (last !== undefined) {
    lengths[last] = (lengths[last] ?? 0) + left
  }
}

/** How a row or a column is divided. */
interface Division {
  /** The columns of the parts of a row, or the rows of those of a column. */
  readonly lengths: readonly number[]
  /** The index of the part that takes what the others leave. */
  readonly rest: number
  /** Whether it is a column that only has room to open one of its lists. */
  readonly folded: boolean
}

function divide(
  kind: "row" | "column",
  parts: readonly ShownPart[],
  total: number,
  input: PlaceInput,
): Division {
  const open = kind === "column" ? openList(parts, total, input.expanded) : null
  const closed = parts.map((part) => {
    const id = panelOf(part)
    return open !== null && id !== null && isList(id) && id !== open
  })
  const rest = restOf(parts, closed)
  const lengths = parts.map(() => 0)
  const sharing: number[] = []
  let free = total
  // What the parts without a length yet need at least.
  let needed = parts.reduce((sum, { least }) => sum + least, 0)
  for (const [index, part] of parts.entries()) {
    const wanted =
      closed[index] === true
        ? part.least
        : index === rest || (open !== null && panelOf(part) === open)
          ? null
          : kind === "row"
            ? columnsOf(part, parts, total)
            : rowsOf(part, parts, total, input)
    if (wanted === null) {
      sharing.push(index)
      continue
    }
    needed -= part.least
    const length = Math.max(part.least, Math.min(wanted, free - needed))
    lengths[index] = length
    free -= length
  }
  const weights = parts.map((part) => {
    const id = panelOf(part)
    return kind === "column" && (id === "changes" || id === "queries") ? 1 : 2
  })
  share(lengths, parts, sharing, weights, free)
  return { lengths, rest, folded: open !== null }
}

/** A part of a row or a column that has a panel on the screen. */
export interface PlacedPart {
  /** Its index in the parts of the layout, where those that are hidden count. */
  readonly index: number
  readonly rect: Rect
  /** The least columns it needs in a row, or rows in a column. */
  readonly least: number
}

/** The parts of a row or a column on the screen. */
export interface PlacedParts {
  /** In the order of the layout. */
  readonly parts: readonly PlacedPart[]
  /** The index, among these, of the part that takes what the others leave. */
  readonly rest: number
  /** Whether it is a column that only has room to open one of its lists: their sizes do not count. */
  readonly folded: boolean
}

/** Divides a rect between the parts of a row or a column that have a panel on the screen. */
export function placeParts(layout: PanelLayout, rect: Rect, input: PlaceInput): PlacedParts {
  const isRow = layout.kind === "row"
  const kind = isRow ? "row" : "column"
  const shown: ShownPart[] = []
  const indexes: number[] = []
  for (const [index, part] of layout.parts.entries()) {
    const ids = shownIn(part, input.hidden)
    if (ids.length > 0) {
      const least = leastOf(part, kind, input.hidden)
      shown.push({ layout: part, ids, least })
      indexes.push(index)
    }
  }
  const { x, y, columns, rows } = rect
  const { lengths, rest, folded } = divide(kind, shown, isRow ? columns : rows, input)
  const parts: PlacedPart[] = []
  let at = 0
  for (const [order, length] of lengths.entries()) {
    parts.push({
      index: indexes[order] ?? 0,
      rect: isRow
        ? { x: x + at, y, columns: length, rows }
        : { x, y: y + at, columns, rows: length },
      least: shown[order]?.least ?? 0,
    })
    at += length
  }
  return { parts, rest, folded }
}

function placeIn(layout: PanelLayout, rect: Rect, input: PlaceInput, placed: PlacedPanel[]): void {
  if (layout.kind === "panel") {
    for (const id of shownIn(layout, input.hidden)) {
      placed.push({ id, rect })
    }
    return
  }
  for (const { index, rect: place } of placeParts(layout, rect, input).parts) {
    const part = layout.parts[index]
    if (part !== undefined) {
      placeIn(part, place, input, placed)
    }
  }
}

/**
 * Divides a rect between the panels of a layout that are on the screen, which cover it. They are in
 * the order of their numbers. The rect must have room for the least size of each: see `leastOf`.
 */
export function placeLayout(layout: PanelLayout, rect: Rect, input: PlaceInput): PlacedPanel[] {
  const placed: PlacedPanel[] = []
  placeIn(layout, rect, input, placed)
  return placed.sort((one, other) => numberOf(one.id) - numberOf(other.id))
}
