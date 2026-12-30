// Moving the blocks of a report and changing their widths: which rows they are then in, and in which
// order. Nothing here knows the screen or the file.
import type { ReportBlock } from "../../core/index.ts"

/** Where a block goes. `from` is its index before. */
export interface Place {
  readonly from: number
  readonly row: number
  readonly width: number
}

/** The widest a block can be made with the keys. A file can have wider ones. */
export const maxWidth = 100

/** The blocks of each row, by their index, from top to bottom and from left to right. */
function rowsOf(blocks: readonly ReportBlock[]): number[][] {
  const numbers = [...new Set(blocks.map(({ row }) => row))].sort((a, b) => a - b)
  return numbers.map((number) =>
    blocks.flatMap(({ row }, index) => (row === number ? [index] : [])),
  )
}

/**
 * Moves a block along its row: to the right, or to the left when `steps` is negative. It stops at
 * the end of the row. Returns null when nothing moves.
 */
export function moveAlong(
  blocks: readonly ReportBlock[],
  index: number,
  steps: number,
): Place[] | null {
  const row = rowsOf(blocks).find((one) => one.includes(index)) ?? []
  const at = row.indexOf(index)
  const to = Math.max(0, Math.min(at + steps, row.length - 1))
  if (at < 0 || to === at) {
    return null
  }
  const moved = row.filter((one) => one !== index)
  moved.splice(to, 0, index)
  // The places of the row in the file stay its own: those of the other rows do not change.
  let next = 0
  return blocks.map((block, place): Place => {
    let from = place
    if (row.includes(place)) {
      from = moved[next] ?? place
      next++
    }
    return { from, row: block.row, width: blocks[from]?.width ?? 1 }
  })
}

/**
 * Moves a block down, or up when `steps` is negative. A block that shares its row first gets one of
 * its own, below or above. A block alone in its row then goes to the end of the next one. The rows
 * are numbered again from 1, and the blocks put in the order of the rows. Returns null when nothing
 * moves.
 */
export function moveAcross(
  blocks: readonly ReportBlock[],
  index: number,
  steps: number,
): Place[] | null {
  const rows = rowsOf(blocks)
  const step = Math.sign(steps)
  let moved = false
  for (let left = Math.abs(steps); left > 0; left--) {
    const at = rows.findIndex((row) => row.includes(index))
    const row = rows[at]
    if (row === undefined) {
      break
    }
    if (row.length > 1) {
      row.splice(row.indexOf(index), 1)
      rows.splice(step > 0 ? at + 1 : at, 0, [index])
    } else {
      const next = at + step
      if (next < 0 || next >= rows.length) {
        break
      }
      rows[next]?.push(index)
      rows.splice(at, 1)
    }
    moved = true
  }
  if (!moved) {
    return null
  }
  return rows.flatMap((row, number) =>
    row.map((from): Place => ({ from, row: number + 1, width: blocks[from]?.width ?? 1 })),
  )
}

/**
 * Makes a block wider, or narrower when `by` is negative, compared with the others of its row.
 * Returns null when its width stays the same.
 */
export function changeWidth(
  blocks: readonly ReportBlock[],
  index: number,
  by: number,
): Place[] | null {
  const width = blocks[index]?.width ?? 1
  const wanted = Math.max(1, Math.min(width + by, Math.max(width, maxWidth)))
  if (wanted === width) {
    return null
  }
  return blocks.map(
    (block, from): Place => ({
      from,
      row: block.row,
      width: from === index ? wanted : block.width,
    }),
  )
}

/** Whether a block has its row for itself, and so all its width. */
export function isAlone(blocks: readonly ReportBlock[], index: number): boolean {
  const row = blocks[index]?.row
  return blocks.filter((block) => block.row === row).length === 1
}
