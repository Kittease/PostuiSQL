// Where the rows that only exist in the queue stand among those of the result. A line of the grid is
// a row of the result or a new one: lines are counted from 0, new rows included.
import type { ProjectedNewRow } from "../queue/projection.ts"

/** The new rows that a grid shows. */
export interface NewRows {
  /** A number that is another one each time `rows` can give something else. */
  readonly revision: () => number
  /** Every one of them, in any order. */
  readonly rows: () => readonly ProjectedNewRow[]
}

/** A place for new rows, above or below a line. */
export interface NewRowSpot {
  readonly side: "above" | "below"
  /** The row of the result on that line, or the one below it when the line is a new row. */
  readonly row: number
  /** The id of the new row on that line, or null. */
  readonly beside: string | null
}

/** What is on a line: a row of the result by its index, or a new one by its position among them. */
export interface GridLine {
  readonly kind: "stored" | "new"
  readonly index: number
}

/** A new row, and the row of the result it stands above. */
interface Place {
  readonly id: string
  readonly before: number
}

/** The first of `count` positions for which a test fails, when it holds for all those before. */
function firstFailing(count: number, holds: (position: number) => boolean): number {
  let low = 0
  let high = count
  while (low < high) {
    const middle = (low + high) >> 1
    if (holds(middle)) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low
}

/**
 * The places of the new rows. A row keeps its place while its insert is undone, for when it is done
 * again. One that was never placed, because it comes from another grid, is above all the others.
 */
export class NewRowPlaces {
  private readonly source: NewRows | null
  private revision = -1
  /** From the top to the bottom, those that are not shown included. */
  private places: Place[] = []
  private shownPlaces: readonly Place[] = []
  private shownRows: readonly ProjectedNewRow[] = []
  private positions = new Map<string, number>()

  /** Without a source, there are no new rows. */
  constructor(source: NewRows | null) {
    this.source = source
  }

  /** How many new rows are shown. */
  get count(): number {
    this.follow()
    return this.shownRows.length
  }

  /** A new row by its position from the top. */
  at(position: number): ProjectedNewRow | null {
    this.follow()
    return position < 0 || position >= this.shownRows.length
      ? null
      : (this.shownRows[position] ?? null)
  }

  /** The position of a new row from the top, or -1 when it is not shown. */
  positionOf(id: string): number {
    this.follow()
    return this.positions.get(id) ?? -1
  }

  /** The row of the result that a new row is above. `rowCount` is how many there are, if known. */
  rowBelow(position: number, rowCount: number | null): number {
    this.follow()
    const before = this.shownPlaces[position]?.before ?? 0
    return rowCount === null ? before : Math.min(before, rowCount)
  }

  /** The line of a new row. */
  lineOf(position: number, rowCount: number | null): number {
    return this.rowBelow(position, rowCount) + position
  }

  /** The line of a row of the result. */
  lineOfRow(index: number, rowCount: number | null): number {
    return (
      index + firstFailing(this.count, (position) => this.rowBelow(position, rowCount) <= index)
    )
  }

  /** What is on a line. Past the end, it is a row of the result that does not exist. */
  onLine(line: number, rowCount: number | null): GridLine {
    const { count } = this
    const above = firstFailing(count, (position) => this.lineOf(position, rowCount) < line)
    return above < count && this.lineOf(above, rowCount) === line
      ? { kind: "new", index: above }
      : { kind: "stored", index: line - above }
  }

  /** Puts new rows at a place, in that order. */
  put(ids: readonly string[], { side, row, beside }: NewRowSpot): void {
    const neighbour = beside === null ? -1 : this.places.findIndex(({ id }) => id === beside)
    const found = neighbour < 0 ? undefined : this.places[neighbour]
    const before = found?.before ?? (side === "above" ? row : row + 1)
    // Above a row, they are the nearest to it. Below, they are the first after it.
    const at =
      found === undefined
        ? firstFailing(this.places.length, (index) => (this.places[index]?.before ?? 0) <= row)
        : side === "above"
          ? neighbour
          : neighbour + 1
    const added = ids.map((id): Place => ({ id, before }))
    this.places = this.places.slice(0, at).concat(added, this.places.slice(at))
    this.revision = -1
  }

  /** Gives the new rows the places they have in another grid. */
  takePlacesOf(other: NewRowPlaces): void {
    this.places = other.places.slice()
    this.revision = -1
  }

  /** Reads the new rows again if they can have changed. */
  private follow(): void {
    const { source } = this
    const revision = source?.revision() ?? 0
    if (revision === this.revision) {
      return
    }
    this.revision = revision
    const rows = new Map<string, ProjectedNewRow>()
    for (const row of source?.rows() ?? []) {
      rows.set(row.row.id, row)
    }
    const placed = new Set(this.places.map(({ id }) => id))
    const unplaced: Place[] = []
    for (const id of rows.keys()) {
      if (!placed.has(id)) {
        unplaced.push({ id, before: 0 })
      }
    }
    if (unplaced.length > 0) {
      this.places = unplaced.concat(this.places)
    }
    const shownPlaces: Place[] = []
    const shownRows: ProjectedNewRow[] = []
    this.positions = new Map()
    for (const place of this.places) {
      const row = rows.get(place.id)
      if (row !== undefined) {
        this.positions.set(place.id, shownRows.length)
        shownPlaces.push(place)
        shownRows.push(row)
      }
    }
    this.shownPlaces = shownPlaces
    this.shownRows = shownRows
  }
}
