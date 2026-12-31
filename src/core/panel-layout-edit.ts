// The changes that a layout can go through. Each one gives another layout: none changes the one it
// is given.
import {
  groupPart,
  joinParts,
  type PanelLayout,
  panelPart,
  panelsIn,
  withoutPanels,
  withSize,
} from "./panel-layout.ts"

/** The number of the panel that takes what the others leave, wherever it is. */
const results = 6

/** Hides some panels where they are, or shows them again, by their numbers. */
export function withHidden(
  layout: PanelLayout,
  panels: readonly number[],
  hidden: boolean,
): PanelLayout {
  if (layout.kind === "panel") {
    return panels.includes(layout.panel) ? panelPart(layout.panel, hidden, layout.size) : layout
  }
  const parts = layout.parts.map((part) => withHidden(part, panels, hidden))
  return groupPart(layout.kind, parts, layout.size)
}

/** The same layout where every size follows the screen and the content. */
export function withoutSizes(layout: PanelLayout): PanelLayout {
  return layout.kind === "panel"
    ? panelPart(layout.panel, layout.hidden, null)
    : groupPart(layout.kind, layout.parts.map(withoutSizes), null)
}

/** A side of a panel. */
export type PanelSide = "left" | "right" | "above" | "below"

/** Where a panel goes: next to another one, along a row or a column. */
interface Move {
  readonly moved: PanelLayout
  readonly target: number
  readonly kind: "row" | "column"
  /** Whether it goes before the other one. */
  readonly first: boolean
  /** Whether it was already in the same row or column: both then keep their sizes. */
  readonly together: boolean
}

function hasPanel({ parts }: PanelLayout, panel: number): boolean {
  return parts.some((part) => part.panel === panel)
}

/** Whether two panels are parts of the same row, or of the same column. */
function areTogether(
  layout: PanelLayout,
  kind: "row" | "column",
  one: number,
  other: number,
): boolean {
  return (
    (layout.kind === kind && hasPanel(layout, one) && hasPanel(layout, other)) ||
    layout.parts.some((part) => areTogether(part, kind, one, other))
  )
}

function put(layout: PanelLayout, move: Move): PanelLayout {
  const { moved, target, kind, first, together } = move
  if (layout.kind === "panel") {
    if (layout.panel !== target) {
      return layout
    }
    const alone = withSize(layout, null)
    // The two share the room of the target, and so its size. With Results, they take what the
    // others leave.
    const size = moved.panel === results ? null : layout.size
    return groupPart(kind, first ? [moved, alone] : [alone, moved], size)
  }
  if (layout.kind !== kind || !hasPanel(layout, target)) {
    const parts = layout.parts.map((part) => put(part, move))
    return groupPart(layout.kind, parts, layout.size)
  }
  const parts = layout.parts.flatMap((part) => {
    if (part.panel === moved.panel) {
      return []
    }
    if (part.panel !== target) {
      return [part]
    }
    const next = together ? part : withSize(part, null)
    return first ? [moved, next] : [next, moved]
  })
  return groupPart(kind, parts, layout.size)
}

function partOf(layout: PanelLayout, panel: number): PanelLayout | null {
  if (layout.panel === panel) {
    return layout
  }
  for (const part of layout.parts) {
    const found = partOf(part, panel)
    if (found !== null) {
      return found
    }
  }
  return null
}

/**
 * Puts a panel right next to another one, on one of its sides. In the same row or column, both keep
 * their sizes. Otherwise it has none, and the two share the room of the other one.
 */
export function withPanelBeside(
  layout: PanelLayout,
  panel: number,
  target: number,
  side: PanelSide,
): PanelLayout {
  const part = partOf(layout, panel)
  if (part === null || panel === target || !panelsIn(layout, false).includes(target)) {
    return layout
  }
  const kind = side === "left" || side === "right" ? "row" : "column"
  const first = side === "left" || side === "above"
  if (areTogether(layout, kind, panel, target)) {
    return put(layout, { moved: part, target, kind, first, together: true })
  }
  const moved = withSize(part, null)
  const others = withoutPanels(layout, [panel]) ?? layout
  return put(others, { moved, target, kind, first, together: false })
}

/**
 * Puts a panel along a whole side of the layout, over all its height or width. It keeps its size when
 * it was already one of the parts of the whole layout along that side. Otherwise it has none.
 */
export function withPanelAtEdge(layout: PanelLayout, panel: number, side: PanelSide): PanelLayout {
  const part = partOf(layout, panel)
  const others = withoutPanels(layout, [panel])
  if (part === null || others === null) {
    return layout
  }
  const kind = side === "left" || side === "right" ? "row" : "column"
  const first = side === "left" || side === "above"
  if (layout.kind === kind && hasPanel(layout, panel)) {
    // Without going through the layout of the others, which loses a size when only one is left.
    const rest = layout.parts.filter((one) => one.panel !== panel)
    return groupPart(kind, first ? [part, ...rest] : [...rest, part], layout.size)
  }
  const moved = withSize(part, null)
  return joinParts(kind, first ? [moved, others] : [others, moved])
}

function withExchanged(layout: PanelLayout, one: PanelLayout, other: PanelLayout): PanelLayout {
  if (layout.kind === "panel") {
    return layout.panel === one.panel ? other : layout.panel === other.panel ? one : layout
  }
  const parts = layout.parts.map((part) => withExchanged(part, one, other))
  return groupPart(layout.kind, parts, layout.size)
}

/**
 * Exchanges two panels, wherever they are. In the same row or column, both keep their sizes.
 * Otherwise they have none.
 */
export function withPanelsExchanged(
  layout: PanelLayout,
  panel: number,
  target: number,
): PanelLayout {
  const [one, other] = [partOf(layout, panel), partOf(layout, target)]
  if (one === null || other === null || panel === target) {
    return layout
  }
  const together =
    areTogether(layout, "row", panel, target) || areTogether(layout, "column", panel, target)
  return together
    ? withExchanged(layout, one, other)
    : withExchanged(layout, withSize(one, null), withSize(other, null))
}

/** What came of moving a panel among the parts around it. */
export interface PanelTurn {
  readonly layout: PanelLayout
  /** The numbers of the panels shown that it was exchanged with. Empty after a rotation. */
  readonly exchanged: readonly number[]
}

/** The numbers of the panels of a part that are shown. `hidden` are those that something else hides. */
function shownPanels(part: PanelLayout, hidden: readonly number[]): number[] {
  const inLayout = panelsIn(part, true)
  return panelsIn(part, false).filter(
    (panel) => !inLayout.includes(panel) && !hidden.includes(panel),
  )
}

/**
 * Changes the order of the parts that are shown, in the nearest row or column where a panel has one
 * beside it. The hidden parts stay where they are among them. Null when no other panel is shown.
 *
 * @param by how far the parts rotate, or null to exchange the one of the panel with the next one, or
 * with the one before when it is the last.
 */
function turn(
  layout: PanelLayout,
  panel: number,
  hidden: readonly number[],
  by: number | null,
): PanelTurn | null {
  const { kind, parts, size } = layout
  const at = parts.findIndex((part) => panelsIn(part, false).includes(panel))
  const part = parts[at]
  if (kind === "panel" || part === undefined) {
    return null
  }
  const inside = turn(part, panel, hidden, by)
  if (inside !== null) {
    const next = parts.map((one, index) => (index === at ? inside.layout : one))
    return { layout: groupPart(kind, next, size), exchanged: inside.exchanged }
  }
  // The places of the parts that are shown.
  const shown = parts.flatMap((one, index) => (shownPanels(one, hidden).length > 0 ? [index] : []))
  const count = shown.length
  const own = shown.indexOf(at)
  if (count < 2 || own < 0) {
    return null
  }
  const other = own === count - 1 ? own - 1 : own + 1
  const next = parts.map((one, index) => {
    const place = shown.indexOf(index)
    if (place < 0) {
      return one
    }
    const from =
      by !== null
        ? (((place - by) % count) + count) % count
        : place === own
          ? other
          : place === other
            ? own
            : place
    return parts[shown[from] ?? index] ?? one
  })
  const beside = by === null ? parts[shown[other] ?? at] : undefined
  return {
    layout: groupPart(kind, next, size),
    exchanged: beside === undefined ? [] : shownPanels(beside, hidden),
  }
}

/**
 * Exchanges a panel with the next part of its row or column, or with the one before when it is the
 * last. A panel that is alone there on the screen goes with the row or the column around. The parts
 * keep their sizes. Null when no other panel is shown.
 *
 * @param hidden the numbers of the panels that are not shown, besides those that the layout hides.
 */
export function withNextExchanged(
  layout: PanelLayout,
  panel: number,
  hidden: readonly number[],
): PanelTurn | null {
  return turn(layout, panel, hidden, null)
}

/**
 * Rotates the parts of the row or the column of a panel, forward or back when `by` is negative, as
 * `withNextExchanged` finds it. The parts keep their sizes. Null when no other panel is shown.
 *
 * @param hidden the numbers of the panels that are not shown, besides those that the layout hides.
 */
export function withPartsRotated(
  layout: PanelLayout,
  panel: number,
  hidden: readonly number[],
  by: number,
): PanelTurn | null {
  return turn(layout, panel, hidden, by)
}
