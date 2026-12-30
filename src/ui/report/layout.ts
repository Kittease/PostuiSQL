// Where the blocks of a report go. The rows of the file are followed as long as each block has the
// columns it needs: on a narrow terminal, a row continues on the line below. When the lines need
// more rows than there are, those around the block with the focus are shown.
import { reportRows } from "../../config/reports.ts"
import type { ReportBlock } from "../../core/index.ts"
import type { Direction } from "../actions.ts"

/** A block on a line, border included. `block` is its index in the report. */
export interface LineBlock {
  readonly block: number
  readonly x: number
  readonly columns: number
}

/** Blocks that stand side by side. */
export type BlockLine = readonly LineBlock[]

/** The columns that a block needs, border included. */
function leastColumns({ chart }: ReportBlock): number {
  return chart.type === "value" ? 16 : 24
}

/** The rows that a block needs, border included. */
function leastRows({ chart }: ReportBlock): number {
  return chart.type === "value" ? 5 : chart.type === "table" ? 6 : 8
}

/** The most rows of a line that only has numbers: large digits, a name and a comparison. */
const tileRows = 7

/** Places blocks side by side, by their index. */
function placeLine(blocks: readonly ReportBlock[], line: readonly number[], columns: number) {
  // They all have the same row in the file, so there is only one.
  const row = reportRows(
    line.flatMap((index) => blocks.slice(index, index + 1)),
    columns,
  ).flat()
  let x = 0
  return line.map((block, index): LineBlock => {
    const width = row.at(index)?.width ?? 0
    const placed: LineBlock = { block, x, columns: width }
    x += width
    return placed
  })
}

/** Arranges blocks in lines of that many columns, from top to bottom. */
export function linesOf(blocks: readonly ReportBlock[], columns: number): BlockLine[] {
  const numbers = [...new Set(blocks.map(({ row }) => row))].sort((a, b) => a - b)
  const lines: BlockLine[] = []
  for (const number of numbers) {
    let line: readonly number[] = []
    let placed: BlockLine = []
    for (const [index, block] of blocks.entries()) {
      if (block.row !== number) {
        continue
      }
      const longer = [...line, index]
      const wider = placeLine(blocks, longer, columns)
      const fits = wider.every((one) => {
        const other = blocks.at(one.block)
        return other === undefined || one.columns >= leastColumns(other)
      })
      if (line.length > 0 && !fits) {
        lines.push(placed)
        line = [index]
        placed = placeLine(blocks, line, columns)
      } else {
        line = longer
        placed = wider
      }
    }
    lines.push(placed)
  }
  return lines
}

/** The lines in view, and the rows of each one. */
export interface VisibleLines {
  /** The index of the first one. */
  readonly first: number
  readonly heights: readonly number[]
}

/** The rows a line needs, and whether it has a use for more than those of a number. */
function needOf(blocks: readonly ReportBlock[], line: BlockLine) {
  const own = line.flatMap(({ block }) => blocks.slice(block, block + 1))
  return {
    least: own.reduce((most, block) => Math.max(most, leastRows(block)), 0),
    grows: own.some(({ chart }) => chart.type !== "value"),
  }
}

/**
 * Chooses the lines in view: all of them when they fit, or else as many as possible, with the one
 * that has the focus. The rows left are for the charts and the tables.
 *
 * @param first the first line that was in view, to move as little as possible.
 */
export function visibleLines(
  blocks: readonly ReportBlock[],
  lines: readonly BlockLine[],
  focused: number,
  first: number,
  rows: number,
): VisibleLines {
  const needs = lines.map((line) => needOf(blocks, line))
  const needed = (from: number, to: number) =>
    needs.slice(from, to).reduce((sum, { least }) => sum + least, 0)
  let from = Math.max(0, Math.min(first, focused, lines.length - 1))
  while (from < focused && needed(from, focused + 1) > rows) {
    from++
  }
  // Leaves no empty place below the last line.
  while (from > 0 && needed(from - 1, lines.length) <= rows) {
    from--
  }
  let to = from + 1
  while (to < lines.length && needed(from, to + 1) <= rows) {
    to++
  }
  const shown = needs.slice(from, to)
  let left = rows - needed(from, to)
  const heights = shown.map(({ least, grows }) => {
    const more = grows ? 0 : Math.max(0, Math.min(left, tileRows - least))
    left -= more
    return least + more
  })
  let growing = shown.filter(({ grows }) => grows).length
  for (const [index, { grows }] of shown.entries()) {
    if (grows) {
      const more = Math.floor(left / growing)
      heights[index] = (heights[index] ?? 0) + more
      left -= more
      growing--
    }
  }
  return { first: from, heights }
}

/** The index of the line that has a block, or 0. */
export function lineOf(lines: readonly BlockLine[], block: number): number {
  return Math.max(
    0,
    lines.findIndex((line) => line.some((one) => one.block === block)),
  )
}

/** The block on that side of another one, or the same one past the last. */
export function blockBeside(
  lines: readonly BlockLine[],
  block: number,
  direction: Direction,
): number {
  const at = lineOf(lines, block)
  const line = lines.at(at) ?? []
  const position = line.findIndex((one) => one.block === block)
  if (position < 0) {
    return block
  }
  const from = line.at(position)
  if (direction === "h" || direction === "l") {
    const next = position + (direction === "l" ? 1 : -1)
    return next < 0 || next >= line.length ? block : (line.at(next)?.block ?? block)
  }
  const next = at + (direction === "j" ? 1 : -1)
  if (from === undefined || next < 0 || next >= lines.length) {
    return block
  }
  // The one that is the most below or above it.
  let best = block
  let widest = 0
  for (const other of lines.at(next) ?? []) {
    const shared =
      Math.min(from.x + from.columns, other.x + other.columns) - Math.max(from.x, other.x)
    if (shared > widest) {
      best = other.block
      widest = shared
    }
  }
  return best
}
