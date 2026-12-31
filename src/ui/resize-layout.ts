// Moves the borders of a layout: "Sizes" in docs/spec.md.
import type { Rect } from "tui"
import { groupPart, type PanelLayout, withSize } from "../core/index.ts"
import { numberOf, type PlaceInput, placeParts } from "./place-layout.ts"
import type { PanelId } from "./state.ts"
import { holds } from "./walk-layout.ts"

/** What came of moving a border. */
export interface Resized {
  /**
   * Whether there is a border to move, even at its limit. In a folded column there is none, since its
   * lists have the rows that the screen leaves them.
   */
  readonly border: "found" | "none" | "folded"
  /** The new layout, or the same one when nothing moved. */
  readonly layout: PanelLayout
}

/** Which border to move, and how far. */
export interface Resize {
  readonly panel: PanelId
  /** Along a row for the width of the panel, or along a column for its height. */
  readonly along: "row" | "column"
  /** The columns or rows that the panel gets, or loses when it is negative. */
  readonly by: number
}

/**
 * Makes a panel wider or taller, in the nearest row or column where it has a neighbour. The border
 * after it moves, or the one before when it is the last. The other parts get the sizes they have on
 * the screen, so that no other border moves, except the one that takes what the others leave.
 *
 * It stops at the least sizes of the two sides. When nothing can move, the layout stays as it is: a
 * size that this screen has no room for is not lost.
 *
 * @param rect the place of the layout, which must have room for its least sizes.
 */
export function resizeLayout(
  layout: PanelLayout,
  rect: Rect,
  input: PlaceInput,
  resize: Resize,
): Resized {
  const { kind, size } = layout
  const at = layout.parts.findIndex((part) => holds(part, numberOf(resize.panel)))
  const part = layout.parts[at]
  if (kind === "panel" || part === undefined) {
    return { border: "none", layout }
  }
  const { parts, rest, folded } = placeParts(layout, rect, input)
  const order = parts.findIndex(({ index }) => index === at)
  const own = parts[order]
  if (own === undefined) {
    return { border: "none", layout }
  }
  const inside = resizeLayout(part, own.rect, input, resize)
  if (inside.border !== "none") {
    const next = layout.parts.map((one, index) => (index === at ? inside.layout : one))
    return { border: inside.border, layout: groupPart(kind, next, size) }
  }
  const other = order === parts.length - 1 ? order - 1 : order + 1
  const neighbour = parts[other]
  if (kind !== resize.along || neighbour === undefined) {
    return { border: "none", layout }
  }
  if (folded) {
    return { border: "folded", layout }
  }
  const lengthOf = (place: Rect) => (kind === "row" ? place.columns : place.rows)
  const most = lengthOf(neighbour.rect) - neighbour.least
  const by = Math.max(own.least - lengthOf(own.rect), Math.min(resize.by, most))
  if (by === 0) {
    return { border: "found", layout }
  }
  const next = [...layout.parts]
  for (const [index, placed] of parts.entries()) {
    const change = index === order ? by : index === other ? -by : 0
    const sized = next[placed.index]
    if (sized !== undefined) {
      const amount = lengthOf(placed.rect) + change
      next[placed.index] = withSize(sized, index === rest ? null : { amount, unit: "cells" })
    }
  }
  return { border: "found", layout: groupPart(kind, next, size) }
}
