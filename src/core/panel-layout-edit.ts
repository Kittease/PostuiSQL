// The changes that a layout can go through. Each one gives another layout: none changes the one it
// is given.
import {
  groupPart,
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
