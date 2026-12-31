// Finds the panels that a screen has no room for: "No room" in docs/spec.md.
import type { Rect } from "tui"
import type { PanelLayout } from "../core/index.ts"
import { leastOf, shownIn } from "./place-layout.ts"
import type { PanelId } from "./state.ts"

/** Whether a room is large enough for the least size of each panel of a layout. */
function fits(layout: PanelLayout, { columns, rows }: Rect, hidden: readonly PanelId[]): boolean {
  return leastOf(layout, "row", hidden) <= columns && leastOf(layout, "column", hidden) <= rows
}

/**
 * The panels of a layout that a room is too small for, none when it fits. They are taken from the one
 * that had the focus last to the one that had it the longest ago, and each one stays when it fits
 * with those that stay before it. So the first one always does, and no panel is left out that has room.
 *
 * @param hidden the panels that are not on the screen, besides those that the layout hides.
 * @param recent the panels, from the one that had the focus last. Those that are missing come after.
 */
export function panelsWithoutRoom(
  layout: PanelLayout,
  room: Rect,
  hidden: readonly PanelId[],
  recent: readonly PanelId[],
): PanelId[] {
  if (fits(layout, room, hidden)) {
    return []
  }
  const shown = shownIn(layout, hidden)
  const others = shown.filter((id) => !recent.includes(id))
  let out = shown
  for (const [index, id] of [...recent.filter((one) => shown.includes(one)), ...others].entries()) {
    const rest = out.filter((one) => one !== id)
    if (index === 0 || fits(layout, room, [...hidden, ...rest])) {
      out = rest
    }
  }
  return out
}
