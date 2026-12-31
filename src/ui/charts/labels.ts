// The names under a chart: all of them when there is room, otherwise one in every few.
import { truncate, widthOf } from "tui"

/** A label and where it starts, in columns from the first slot. */
export interface PlacedLabel {
  readonly column: number
  readonly text: string
}

/** The shortest a label can be cut to and still say something. */
const shortest = 3

/** Puts a text on one line, without control characters. */
export function onOneLine(label: string): string {
  return label.replace(/[\s\p{Cc}]+/gu, " ").trim()
}

/**
 * Places the names of categories that are `slot` columns wide each. Labels are cut only when they
 * can still be told apart: `2026-01` and `2026-02` never both become `202…`. Otherwise fewer of
 * them are shown, at a regular distance. Two labels never touch.
 */
export function placeLabels(labels: readonly string[], slot: number): readonly PlacedLabel[] {
  const texts = labels.map(onOneLine)
  const columns = slot * labels.length
  for (let every = 1; every <= Math.max(1, labels.length); every++) {
    const shown = texts.filter((_, index) => index % every === 0)
    const longest = shown.reduce((most, text) => Math.max(most, widthOf(text)), 0)
    const room = every * slot - 1
    if (room < Math.min(shortest, longest)) {
      continue
    }
    const cut = shown.map((text) => truncate(text, room))
    if (longest > room && new Set(cut).size < new Set(shown).size) {
      continue
    }
    const placed: PlacedLabel[] = []
    for (const [index, text] of cut.entries()) {
      // Under the middle of its slot, or from its start when it needs the slots that follow.
      const middle = Math.max(0, Math.floor((slot - widthOf(text)) / 2))
      const column = index * every * slot + middle
      if (text !== "" && column + widthOf(text) <= columns) {
        placed.push({ column, text })
      }
    }
    return placed
  }
  return []
}

/** A label for a point, and the column of that point. */
export interface PointLabel {
  readonly center: number
  readonly text: string
}

/**
 * Places labels under their points, moved inside when they would cross an edge. Returns null when
 * one is too long, or when two are closer than `gap` columns.
 */
export function placeAll(
  labels: readonly PointLabel[],
  columns: number,
  gap: number,
): readonly PlacedLabel[] | null {
  const placed: PlacedLabel[] = []
  let free = 0
  for (const { center, text } of labels) {
    const width = widthOf(text)
    const middle = center - Math.floor(width / 2)
    const column = Math.max(0, Math.min(middle, columns - width))
    if (width > columns || column < free) {
      return null
    }
    if (width > 0) {
      placed.push({ column, text })
      free = column + width + gap
    }
  }
  return placed
}

/**
 * Places the names of points spread over `columns`: all of them, or one in every few. Like those
 * of `placeLabels`, they are cut only when they can still be told apart.
 */
export function placePoints(
  labels: readonly string[],
  columns: number,
  columnOf: (index: number) => number,
): readonly PlacedLabel[] {
  const distance = labels.length < 2 ? columns : (columns - 1) / (labels.length - 1)
  for (let every = Math.ceil(2 / distance); every <= Math.max(1, labels.length); every++) {
    // Goes from one to the next: with thousands of points, passing the others each time is slow.
    const shown: string[] = []
    for (let index = 0; index < labels.length; index += every) {
      shown.push(onOneLine(labels[index] ?? ""))
    }
    const longest = shown.reduce((most, text) => Math.max(most, widthOf(text)), 0)
    const room = shown.length < 2 ? columns : Math.floor(every * distance) - 1
    if (room < Math.min(shortest, longest)) {
      continue
    }
    const cut = shown.map((text) => truncate(text, room))
    if (longest > room && new Set(cut).size < new Set(shown).size) {
      continue
    }
    const points = cut.map((text, index): PointLabel => {
      return { center: columnOf(index * every), text }
    })
    const placed = placeAll(points, columns, 1)
    if (placed !== null) {
      return placed
    }
  }
  return []
}
