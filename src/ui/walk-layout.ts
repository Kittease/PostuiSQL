// Finds the panel to go to in a layout: beside another one, or by the order of the numbers.
import type { PanelLayout } from "../core/index.ts"
import type { Direction } from "./actions.ts"
import { numberOf, shownIn } from "./place-layout.ts"
import type { PanelId } from "./state.ts"

/** What a move of the focus depends on, besides the layout. */
export interface WalkInput {
  /** The panels that are not on the screen, besides those that the layout hides. */
  readonly hidden: readonly PanelId[]
  /** Every panel, from the one that had the focus last to the one that had it the longest ago. */
  readonly recent: readonly PanelId[]
}

/** Whether a panel is in a part, on the screen or not. */
export function holds(layout: PanelLayout, panel: number): boolean {
  return layout.kind === "panel"
    ? layout.panel === panel
    : layout.parts.some((part) => holds(part, panel))
}

/** Whether a direction goes along a row or a column, and not across it. */
function isAlong({ kind }: PanelLayout, direction: Direction): boolean {
  return kind === (direction === "h" || direction === "l" ? "row" : "column")
}

/** The parts that have a panel on the screen, in the order in which a direction meets them. */
function shownParts(
  parts: readonly PanelLayout[],
  direction: Direction,
  { hidden }: WalkInput,
): PanelLayout[] {
  const shown = parts.filter((part) => shownIn(part, hidden).length > 0)
  return direction === "h" || direction === "k" ? shown.toReversed() : shown
}

/**
 * The panel where a move enters a part: the nearest one along the way, and the one that had the
 * focus last across it. Null when none is on the screen.
 */
function enter(layout: PanelLayout, direction: Direction, input: WalkInput): PanelId | null {
  const { hidden, recent } = input
  const shown = shownIn(layout, hidden)
  if (layout.kind === "panel") {
    return shown[0] ?? null
  }
  const parts = shownParts(layout.parts, direction, input)
  const last = recent.find((id) => shown.includes(id))
  const next =
    isAlong(layout, direction) || last === undefined
      ? parts[0]
      : parts.find((part) => holds(part, numberOf(last)))
  return next === undefined ? null : enter(next, direction, input)
}

/**
 * The panel on that side of another one: in the next part of the nearest row or column that has one
 * there. Null when there is none.
 */
export function panelBeside(
  layout: PanelLayout,
  from: PanelId,
  direction: Direction,
  input: WalkInput,
): PanelId | null {
  const { parts } = layout
  const at = parts.findIndex((part) => holds(part, numberOf(from)))
  const part = parts[at]
  if (part === undefined) {
    return null
  }
  const inside = panelBeside(part, from, direction, input)
  if (inside !== null || !isAlong(layout, direction)) {
    return inside
  }
  const isBack = direction === "h" || direction === "k"
  const next = shownParts(isBack ? parts.slice(0, at) : parts.slice(at + 1), direction, input)[0]
  return next === undefined ? null : enter(next, direction, input)
}

/** The panels of a layout that are on the screen, in the order of their numbers. */
export function panelsByNumber(layout: PanelLayout, hidden: readonly PanelId[]): PanelId[] {
  return shownIn(layout, hidden).sort((one, other) => numberOf(one) - numberOf(other))
}
