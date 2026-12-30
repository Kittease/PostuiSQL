// The lines between the boxes of the Relations tab, as characters.
import { relationKey } from "../../db/relations.ts"
import type { RelationBox, RelationEdge, RelationsLayout } from "../../db/relations-layout.ts"

/** One character of a line. */
export interface LineCell {
  readonly x: number
  readonly y: number
  readonly text: string
  /** Whether a line of the table with the focus passes there. */
  readonly strong: boolean
}

// The sides of a cell that a line touches.
const right = 1
const down = 2
const left = 4
const up = 8

/** The character that joins some sides of a cell: the index is their sum. */
const joints = [..." ─│╭──╮┬│╰│├╯┴┤┼"]

/** A cell while the lines are drawn. */
interface Joint {
  readonly x: number
  readonly y: number
  sides: number
  strong: boolean
  arrow: string
}

/** Draws the foreign keys of a layout. Lines that share a cell are joined in one character. */
export function lineCells(layout: RelationsLayout, focused: string): LineCell[] {
  const cells = new Map<string, Joint>()
  const boxes = new Map<string, RelationBox>()
  for (const box of layout.boxes) {
    boxes.set(relationKey(box.relation), box)
  }
  const touch = (x: number, y: number, sides: number, strong: boolean): Joint => {
    const key = `${x},${y}`
    const cell = cells.get(key) ?? { x, y, sides: 0, strong: false, arrow: "" }
    cell.sides |= sides
    cell.strong ||= strong
    cells.set(key, cell)
    return cell
  }

  const drawEdge = ({ foreignKey, segments }: RelationEdge): void => {
    const [fromKey, toKey] = [relationKey(foreignKey.from), relationKey(foreignKey.to)]
    const strong = fromKey === focused || toKey === focused
    for (const { from, to } of segments) {
      const isFlat = from.y === to.y
      const [startX, endX] = [Math.min(from.x, to.x), Math.max(from.x, to.x)]
      const [startY, endY] = [Math.min(from.y, to.y), Math.max(from.y, to.y)]
      for (let x = startX, y = startY; x < endX || y < endY; ) {
        touch(x, y, isFlat ? right : down, strong)
        x += isFlat ? 1 : 0
        y += isFlat ? 0 : 1
        touch(x, y, isFlat ? left : up, strong)
      }
    }
    const first = segments.at(0)?.from
    const last = segments.at(-1)?.to
    if (first !== undefined && last !== undefined) {
      const isLeftOf = (key: string, x: number) => x < (boxes.get(key)?.x ?? 0)
      touch(first.x, first.y, isLeftOf(fromKey, first.x) ? right : left, strong)
      touch(last.x, last.y, 0, strong).arrow = isLeftOf(toKey, last.x) ? "▶" : "◀"
    }
  }
  for (const edge of layout.edges) {
    drawEdge(edge)
  }
  return [...cells.values()].map(
    ({ x, y, sides, strong, arrow }): LineCell => ({
      x,
      y,
      text: arrow === "" ? (joints[sides] ?? " ") : arrow,
      strong,
    }),
  )
}
