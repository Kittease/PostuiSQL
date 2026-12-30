// A list or a tree: its items, the row under the cursor and the folded branches. It knows nothing
// of the keys (`list.actions.ts`) nor of the screen (`list-view.ts`).
//
// A tree is a list in the order it is read: the children of a branch are the deeper items that
// follow it.
import { findMatch } from "tui"

/**
 * An item of a list.
 * - `item`: a row to open.
 * - `branch`: a row that folds and unfolds the deeper items after it.
 * - `header`: the title of a section. The cursor skips it.
 */
export interface ListItem {
  /** Unique in the list, and the same after a refresh: the cursor and the folds follow it. */
  readonly id: string
  /** What the row says, and what a search looks in. */
  readonly label: string
  readonly kind: "item" | "branch" | "header"
  /** How many branches the item is in: 0 in a flat list. */
  readonly depth: number
}

/** The place a search started from, to go back to it. */
interface SearchOrigin {
  /** The item that was under the cursor, or null in a list without any. */
  readonly id: string | null
  readonly offset: number
  readonly folded: ReadonlySet<string>
}

/** What the list looks for. */
export interface ListSearch {
  /** Plain text. Its case only matters when it has a capital letter. */
  pattern: string
  /** Set while the pattern is being typed. */
  origin: SearchOrigin | null
  /** Whether the pattern typed so far is nowhere in the list. */
  missed: boolean
}

/**
 * The state of a list. Create it with `createList`, fill it with `setItems`, and change it with
 * the functions of this module.
 */
export interface ListState {
  items: readonly ListItem[]
  /** The ids of the folded branches. */
  folded: Set<string>
  /** The items that no folded branch hides, as indexes of `items` in ascending order. */
  visible: readonly number[]
  /** The row under the cursor, as an index of `visible`, or -1 when no row can have it. */
  cursor: number
  search: ListSearch
  /** The first row in view. Drawing the list brings it to where the cursor is visible. */
  offset: number
  /** How many rows were in view when the list was last drawn, for the moves by a page. */
  rows: number
}

/** Creates an empty list. `folded` has the ids of the branches to show folded at first. */
export function createList(folded: readonly string[] = []): ListState {
  return {
    items: [],
    folded: new Set(folded),
    visible: [],
    cursor: -1,
    search: { pattern: "", origin: null, missed: false },
    offset: 0,
    rows: 0,
  }
}

/** The item of a row, or undefined outside the list. */
export function itemAt(list: ListState, row: number): ListItem | undefined {
  if (row < 0 || row >= list.visible.length) {
    return undefined
  }
  return list.items[list.visible[row] ?? 0]
}

/** The item under the cursor. */
export function currentItem(list: ListState): ListItem | undefined {
  return itemAt(list, list.cursor)
}

function canHaveCursor(list: ListState, row: number): boolean {
  const item = itemAt(list, row)
  return item !== undefined && item.kind !== "header"
}

/** The first row from `row` on, in the direction of `step`, that can have the cursor. Or -1. */
function rowFrom(list: ListState, row: number, step: 1 | -1): number {
  let at = row
  while (at >= 0 && at < list.visible.length) {
    if (canHaveCursor(list, at)) {
      return at
    }
    at += step
  }
  return -1
}

/** Puts the cursor on a row, or on the nearest one that can have it, looking down first. */
function putCursor(list: ListState, row: number): void {
  const wanted = Math.max(0, Math.min(row, list.visible.length - 1))
  const below = rowFrom(list, wanted, 1)
  list.cursor = below >= 0 ? below : rowFrom(list, wanted, -1)
}

/** Works out the visible rows again, after a change of the items or of the folds. */
function layRows(list: ListState): void {
  const visible: number[] = []
  // The depth of the folded branch being skipped.
  let hidden = Number.POSITIVE_INFINITY
  for (const [index, { id, kind, depth }] of list.items.entries()) {
    if (depth > hidden) {
      continue
    }
    hidden = kind === "branch" && list.folded.has(id) ? depth : Number.POSITIVE_INFINITY
    visible.push(index)
  }
  list.visible = visible
}

/** The row of an item given by its index, or of the last visible one before it. */
function rowOf(list: ListState, index: number): number {
  let low = 0
  let high = list.visible.length
  while (low < high) {
    const middle = (low + high) >> 1
    if ((list.visible[middle] ?? 0) <= index) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low - 1
}

/** The branch that contains an item, as an index of `items`, or -1. */
function parentOf(list: ListState, index: number): number {
  const depth = list.items[index]?.depth ?? 0
  for (let at = index - 1; at >= 0; at--) {
    const item = list.items[at]
    if (item !== undefined && item.kind === "branch" && item.depth < depth) {
      return at
    }
  }
  return -1
}

/** Unfolds what hides an item, and puts the cursor on it. */
function reveal(list: ListState, index: number): void {
  let changed = false
  for (let at = parentOf(list, index); at >= 0; at = parentOf(list, at)) {
    changed = list.folded.delete(list.items[at]?.id ?? "") || changed
  }
  if (changed) {
    layRows(list)
  }
  putCursor(list, rowOf(list, index))
}

/**
 * Replaces the items. The cursor stays on the same item, or on the same row when that item is
 * gone. A branch that was folded still is.
 */
export function setItems(list: ListState, items: readonly ListItem[]): void {
  const id = currentItem(list)?.id
  const row = list.cursor
  list.items = items
  layRows(list)
  const index = id === undefined ? -1 : items.findIndex((item) => item.id === id)
  putCursor(list, index < 0 ? row : rowOf(list, index))
  if (list.search.origin !== null) {
    typePattern(list, list.search.pattern)
  }
}

/** Moves the cursor by that many items, down or up, and not past the ends. */
export function moveCursor(list: ListState, count: number): void {
  const step = count < 0 ? -1 : 1
  let left = Math.abs(count)
  while (left > 0) {
    const next = rowFrom(list, list.cursor + step, step)
    if (next < 0) {
      return
    }
    list.cursor = next
    left--
  }
}

/** Moves the cursor and what is in view by that many half pages, down or up. */
export function movePage(list: ListState, count: number): void {
  if (list.cursor < 0) {
    return
  }
  const last = list.visible.length - 1
  const distance = count * Math.max(1, list.rows >> 1)
  const wanted = Math.max(0, Math.min(list.cursor + distance, last))
  const step = count < 0 ? -1 : 1
  const beyond = rowFrom(list, wanted, step)
  list.cursor = beyond >= 0 ? beyond : rowFrom(list, wanted, step === 1 ? -1 : 1)
  list.offset = Math.max(0, Math.min(list.offset + distance, last))
}

/** Puts the cursor on the item with that number, from 1, or on the last one. */
export function goToItem(list: ListState, number: number): void {
  list.cursor = rowFrom(list, 0, 1)
  moveCursor(list, number - 1)
}

/** Puts the cursor on the item with that id, and unfolds what hides it. Does nothing without it. */
export function goToId(list: ListState, id: string): void {
  const index = list.items.findIndex((item) => item.id === id)
  if (index >= 0) {
    reveal(list, index)
  }
}

/** Puts the cursor on the last item. */
export function goToEnd(list: ListState): void {
  list.cursor = rowFrom(list, list.visible.length - 1, -1)
}

/**
 * Puts the cursor on the item drawn on a line of the view, counted from 0. Does nothing where there
 * is none, nor on a header.
 */
export function goToLine(list: ListState, line: number): void {
  const row = list.offset + line
  if (line >= 0 && line < list.rows && canHaveCursor(list, row)) {
    list.cursor = row
  }
}

/**
 * Moves what is in view by a number of rows, down or up, and not past the ends. The cursor only
 * moves to stay in view.
 */
export function scrollList(list: ListState, distance: number): void {
  const rows = Math.max(1, list.rows)
  const lowest = Math.max(0, list.visible.length - rows)
  const offset = Math.max(0, Math.min(list.offset + distance, lowest))
  const last = offset + rows - 1
  list.offset = offset
  if (list.cursor < 0) {
    return
  }
  if (list.cursor < offset || list.cursor > last) {
    const step = list.cursor < offset ? 1 : -1
    const edge = step === 1 ? offset : last
    const inside = rowFrom(list, edge, step)
    list.cursor = inside >= 0 ? inside : rowFrom(list, edge, step === 1 ? -1 : 1)
  }
  // Just below a header, the cursor would bring it back into view, and the list would not move.
  while (distance > 0 && offsetFor(list, rows) < offset) {
    const next = rowFrom(list, list.cursor + 1, 1)
    if (next < 0) {
      return
    }
    list.cursor = next
  }
}

/** Folds or unfolds the branch under the cursor. Does nothing on another item. */
export function toggleFold(list: ListState): void {
  const item = currentItem(list)
  if (item?.kind !== "branch") {
    return
  }
  if (!list.folded.delete(item.id)) {
    list.folded.add(item.id)
  }
  // The rows up to the branch are the same: the cursor is still on it.
  layRows(list)
}

/**
 * Folds the branch under the cursor. On another item, or on a branch already folded, folds the
 * branch that contains it, which gets the cursor.
 */
export function fold(list: ListState): void {
  const item = currentItem(list)
  if (item === undefined) {
    return
  }
  const index = list.visible[list.cursor] ?? 0
  const open = item.kind === "branch" && !list.folded.has(item.id)
  const branch = open ? index : parentOf(list, index)
  if (branch < 0) {
    return
  }
  list.folded.add(list.items[branch]?.id ?? "")
  layRows(list)
  putCursor(list, rowOf(list, branch))
}

/** The first row to draw so that the cursor is among `rows` rows, moving the view the least. */
export function offsetFor(list: ListState, rows: number): number {
  let { offset } = list
  if (list.cursor >= 0) {
    // The headers just above the cursor come into view with it: nothing else could show them.
    let top = list.cursor
    while (list.cursor - top < rows - 1 && itemAt(list, top - 1)?.kind === "header") {
      top--
    }
    offset = Math.max(list.cursor - rows + 1, Math.min(offset, top))
  }
  return Math.max(0, Math.min(offset, list.visible.length - rows))
}

/** The items that match the pattern, folded ones included, as indexes of `items`. */
function matchesOf({ items, search }: ListState): number[] {
  const matches: number[] = []
  for (const [index, { kind, label }] of items.entries()) {
    if (kind !== "header" && findMatch(label, search.pattern) >= 0) {
      matches.push(index)
    }
  }
  return matches
}

/** Starts a search from the cursor: `typePattern` gives it its text. */
export function startSearch(list: ListState): void {
  const id = currentItem(list)?.id ?? null
  const origin = { id, offset: list.offset, folded: new Set(list.folded) }
  list.search = { pattern: "", origin, missed: false }
}

/** Puts the cursor, the folds and the view back to where the search started. */
function goToOrigin(list: ListState, { id, offset, folded }: SearchOrigin): void {
  list.folded = new Set(folded)
  layRows(list)
  const index = list.items.findIndex((item) => item.id === id)
  putCursor(list, index < 0 ? list.cursor : rowOf(list, index))
  list.offset = offset
}

/**
 * Changes the text of the search that has started, and goes to the first match from where it
 * started, around the end of the list. Without a match, the cursor is where it started.
 */
export function typePattern(list: ListState, pattern: string): void {
  const { origin } = list.search
  if (origin === null) {
    return
  }
  goToOrigin(list, origin)
  list.search = { pattern, origin, missed: false }
  if (pattern === "") {
    return
  }
  const matches = matchesOf(list)
  const from = list.visible[Math.max(0, list.cursor)] ?? 0
  const match = matches.find((index) => index >= from) ?? matches[0]
  if (match === undefined) {
    list.search.missed = true
  } else {
    reveal(list, match)
  }
}

/** Ends the typing and keeps the pattern, for `searchAgain`. Returns whether it is in the list. */
export function acceptSearch(list: ListState): boolean {
  const { pattern, missed } = list.search
  list.search = { pattern, origin: null, missed: false }
  return !missed
}

/** Goes back to where the search started and forgets the pattern. */
export function cancelSearch(list: ListState): void {
  const { origin } = list.search
  if (origin !== null) {
    goToOrigin(list, origin)
  }
  list.search = { pattern: "", origin: null, missed: false }
}

/**
 * Goes that many matches down, or up when it is negative, around the ends of the list. Returns
 * whether there is a match.
 */
export function searchAgain(list: ListState, count: number): boolean {
  const matches = matchesOf(list)
  const current = list.visible[Math.max(0, list.cursor)] ?? 0
  // How many matches are before the cursor, and how many before it or under it.
  const before = matches.filter((index) => index < current).length
  const reached = matches.filter((index) => index <= current).length
  const wanted = count > 0 ? reached + count - 1 : before + count
  // The remainder is negative before the first match: `at` counts those from the end.
  const match = matches.length === 0 ? undefined : matches.at(wanted % matches.length)
  if (match === undefined) {
    return false
  }
  reveal(list, match)
  return true
}
