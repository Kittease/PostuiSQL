// The layout of the panels as a tree: "Layout" in docs/spec.md. It knows panels by their numbers
// only. What each one needs, and where it goes on a screen, is in src/ui/place-layout.ts.

/** The size that was given to a part: columns in a row and rows in a column, borders included. */
export interface PartSize {
  readonly amount: number
  /** What the amount counts: columns or rows, or hundredths of the row or the column. */
  readonly unit: "cells" | "percent"
}

/**
 * A part of a layout. The three kinds have the same properties, as scriptc wants of objects that are
 * used together: make them with `panelPart` and `groupPart`.
 */
export interface PanelLayout {
  /** A panel, a row of parts side by side, or a column of parts one above the other. */
  readonly kind: "panel" | "row" | "column"
  /** The number of the panel, from 1, or 0 for a row or a column. */
  readonly panel: number
  /** Whether the panel is off the screen, and keeps its place. Always false for a row or a column. */
  readonly hidden: boolean
  /** The parts of a row, from the left, or of a column, from the top. Empty for a panel. */
  readonly parts: readonly PanelLayout[]
  /** Null for a size that follows the screen and the content. */
  readonly size: PartSize | null
}

/** A panel, by its number. */
export function panelPart(panel: number, hidden: boolean, size: PartSize | null): PanelLayout {
  return { kind: "panel", panel, hidden, parts: [], size }
}

/** A row or a column. It has at least two parts, and none of its own kind. */
export function groupPart(
  kind: "row" | "column",
  parts: readonly PanelLayout[],
  size: PartSize | null,
): PanelLayout {
  return { kind, panel: 0, hidden: false, parts, size }
}
