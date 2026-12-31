// Layouts to try the panels in, besides the built-in one. A panel is given by its number, which is
// negative for a hidden one.
import { groupPart, type PanelLayout, panelPart } from "../../src/core/index.ts"

type Part = number | PanelLayout

function group(kind: "row" | "column", parts: readonly Part[]): PanelLayout {
  return groupPart(
    kind,
    parts.map((part) =>
      typeof part === "number" ? panelPart(Math.abs(part), part < 0, null) : part,
    ),
    null,
  )
}

/** Parts side by side. */
export function row(...parts: readonly Part[]): PanelLayout {
  return group("row", parts)
}

/** Parts one above the other. */
export function column(...parts: readonly Part[]): PanelLayout {
  return group("column", parts)
}

/** `1/2/3/4 | 5/6`: the built-in layout. */
export const layoutA = row(column(1, 2, 3, 4), column(5, 6))

/** `2/5 | 6`: the lists that are not in the line are hidden on the far left. */
export const layoutB = row(column(-1, -3, -4), column(2, 5), 6)

/** `6/(1/2/3/4 | 5)`: Results over the whole width. */
export const layoutC = column(6, row(column(1, 2, 3, 4), 5))
