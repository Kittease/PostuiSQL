// Draws bars with eighths of a cell. A cell has two colours, that of its block and that of its
// background, so it can show the limit between two parts exactly, but not three parts.
import type { Color, StyleInput } from "tui"
import { type Area, put } from "../draw.ts"

/** A piece of a bar. */
export interface Part {
  /** Null for what is left empty. */
  readonly color: Color | null
  /** Its length in eighths of a cell. */
  readonly eighths: number
}

const lowerBlocks = [" ", "▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"]
const leftBlocks = [" ", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"]

/** The parts with a length in one cell of a bar, with the empty end of the cell. */
function partsInCell(parts: readonly Part[], cell: number): Part[] {
  const inside: Part[] = []
  const [start, end] = [cell * 8, cell * 8 + 8]
  const append = (color: Color | null, eighths: number) => {
    const last = inside.at(-1)
    if (last !== undefined && last.color === color) {
      inside[inside.length - 1] = { color, eighths: last.eighths + eighths }
    } else if (eighths > 0) {
      inside.push({ color, eighths })
    }
  }
  let from = 0
  for (const part of parts) {
    const to = from + part.eighths
    append(part.color, Math.max(0, Math.min(to, end) - Math.max(from, start)))
    from = to
  }
  append(null, Math.max(0, end - Math.max(from, start)))
  return inside
}

/**
 * Reduces a cell to the two parts it can show. The end of the bar never moves: only the limits
 * between colours do, by less than a cell.
 */
export function cellParts(parts: readonly Part[], cell: number): readonly Part[] {
  const inside = partsInCell(parts, cell)
  const last = inside.at(-1)
  if (inside.length <= 2 || last === undefined) {
    return inside
  }
  const filled = last.color === null ? inside.slice(0, -1) : inside
  const bySize = filled
    .map((part, index) => ({ part, index }))
    .sort((a, b) => b.part.eighths - a.part.eighths || a.index - b.index)
  const [first, second] = bySize
  if (first === undefined || second === undefined) {
    return inside
  }
  if (last.color === null) {
    return [{ color: first.part.color, eighths: 8 - last.eighths }, last]
  }
  const [start, end] = first.index < second.index ? [first, second] : [second, first]
  const eighths = Math.round((8 * start.part.eighths) / (start.part.eighths + end.part.eighths))
  return [
    { color: start.part.color, eighths },
    { color: end.part.color, eighths: 8 - eighths },
  ]
}

function lengthOf(parts: readonly Part[]): number {
  return parts.reduce((total, part) => total + part.eighths, 0)
}

/** The style of a block drawn in one colour over another. Without a second one, the background. */
function blockStyle(front: Color, back: Color | null): StyleInput {
  return back === null ? { fg: front } : { fg: front, bg: back }
}

/**
 * Draws a vertical bar that starts at the zero line and goes up or down. The first part touches
 * the line. Blocks only exist for the lower part of a cell, so the end of a bar that goes down is
 * the block of what is left, with its two colours swapped.
 */
export function drawColumn(
  area: Area,
  column: number,
  width: number,
  zeroRow: number,
  direction: "up" | "down",
  parts: readonly Part[],
): void {
  const cells = Math.ceil(lengthOf(parts) / 8)
  for (let cell = 0; cell < cells; cell++) {
    const row = direction === "up" ? zeroRow - 1 - cell : zeroRow + 1 + cell
    const [first, second] = cellParts(parts, cell)
    if (first === undefined || first.color === null) {
      continue
    }
    const back = second?.color ?? null
    if (direction === "up" || second === undefined) {
      const block = lowerBlocks[first.eighths] ?? ""
      put(area, column, row, block.repeat(width), blockStyle(first.color, back))
    } else {
      const block = (lowerBlocks[second.eighths] ?? "").repeat(width)
      const style =
        back === null ? { fg: first.color, inverse: true } : blockStyle(back, first.color)
      put(area, column, row, block, style)
    }
  }
}

/** Draws a horizontal bar from the left of the area, one row high. */
export function drawRow(area: Area, row: number, parts: readonly Part[]): void {
  const cells = Math.ceil(lengthOf(parts) / 8)
  for (let cell = 0; cell < cells; cell++) {
    const [first, second] = cellParts(parts, cell)
    if (first !== undefined && first.color !== null) {
      const style = blockStyle(first.color, second?.color ?? null)
      put(area, cell, row, leftBlocks[first.eighths] ?? "", style)
    }
  }
}
