// The columns of the grid, and which of them fit on the screen.
import { widthOf } from "tui"
import type { ValueKind } from "../../pg/types/index.ts"

/** What the header and the cells of a column need to know about it. */
export interface GridColumn {
  readonly name: string
  /** What its values are, which decides how they are drawn. */
  readonly kind: ValueKind
  /** Its type as the user reads it, such as `timestamptz`. */
  readonly typeName: string
  readonly align: "left" | "right"
  /** What the header says of the keys it belongs to. The primary key wins. */
  readonly key: "pk" | "fk" | null
  /** Whether its values point to a row of another table. Those of a primary key can too. */
  readonly reference: boolean
  /** How the rows are sorted by it. */
  readonly sort: "ascending" | "descending" | null
}

/** The keys a column belongs to. */
export interface ColumnKeys {
  readonly primary: boolean
  readonly foreign: boolean
}

/**
 * Describes a column that the rows are not sorted by. Numbers are aligned on the right. Take the
 * kind and the name of the type from its codec: without a name, the kind stands for it.
 */
export function columnOf(
  name: string,
  kind: ValueKind,
  keys: ColumnKeys,
  typeName: string = kind,
): GridColumn {
  return {
    name,
    kind,
    typeName,
    align: kind === "number" ? "right" : "left",
    key: keys.primary ? "pk" : keys.foreign ? "fk" : null,
    reference: keys.foreign,
    sort: null,
  }
}

/** The widest a column gets by itself. Longer values are cut, unless the user widens it. */
export const maxColumnWidth = 28

/** The empty screen columns between two columns. */
export const columnGap = 2

/** What the header writes after the name for a key. */
export function keyMarker(column: GridColumn): string {
  return column.key === null ? "" : ` ${column.key}`
}

/** What the header writes at the end of the column the rows are sorted by. */
export function sortMarker(column: GridColumn): string {
  return column.sort === null ? "" : column.sort === "ascending" ? " ▲" : " ▼"
}

/** The width that shows the whole header of a column. */
export function headerWidth(column: GridColumn): number {
  return widthOf(column.name + keyMarker(column) + sortMarker(column))
}

/** A column on the screen. */
export interface PlacedColumn {
  readonly index: number
  /** From the left of the place given to the columns. */
  readonly x: number
  /** Less than the column wants when it does not fit. */
  readonly width: number
}

/** What decides which columns are on the screen. Hidden columns are not counted. */
export interface ColumnFit {
  /** The first column shown until now. */
  readonly left: number
  /** The column that has to be in view. */
  readonly cursor: number
  /** How many columns there are. */
  readonly count: number
  /** The width there is for the columns. */
  readonly room: number
}

/**
 * Picks the columns to show: they scroll as little as possible to have all of the cursor's column
 * in view, and leave no empty place on the right while some are hidden on the left. The last one
 * may be cut. `widthAt` is only called for the columns shown, and for at most one more on each
 * side: measuring a column means reading its values.
 */
export function fitColumns(fit: ColumnFit, widthAt: (index: number) => number): PlacedColumn[] {
  const { cursor, count, room } = fit
  if (count === 0 || room <= 0) {
    return []
  }
  const wanted = (index: number) => Math.min(widthAt(index), room)
  let first = cursor
  let used = wanted(cursor)
  const takeLeft = (limit: number) => {
    while (first > limit) {
      const more = wanted(first - 1) + columnGap
      if (used + more > room) {
        return
      }
      used += more
      first--
    }
  }
  takeLeft(Math.min(fit.left, cursor))
  let last = cursor
  while (last < count - 1 && used + columnGap < room) {
    last++
    used += columnGap + wanted(last)
  }
  if (last === count - 1) {
    takeLeft(0)
  }

  const placed: PlacedColumn[] = []
  let x = 0
  for (let index = first; index <= last; index++) {
    const width = Math.min(wanted(index), room - x)
    placed.push({ index, x, width })
    x += width + columnGap
  }
  return placed
}
