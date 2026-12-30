// The line where the text of a search is typed, at the bottom of what is searched.
import { widthOf } from "tui"
import { type Area, put } from "../draw.ts"
import { clustersOf } from "../editor/graphemes.ts"

/** The end of a text, in at most that many columns. */
function endOf(text: string, columns: number): string {
  const clusters = clustersOf(text)
  while (clusters.length > 0 && widthOf(clusters.join("")) > columns) {
    clusters.shift()
  }
  return clusters.join("")
}

/**
 * Draws what is typed after `/`, with the cursor of the terminal at its end. `missed` tells that
 * nothing matches it.
 */
export function drawSearchLine(area: Area, pattern: string, missed: boolean): void {
  const { frame, theme, rect } = area
  const note = missed ? " no match" : ""
  const room = Math.max(0, rect.columns - 2 - widthOf(note))
  const end = put(area, 0, 0, `/${endOf(pattern, room)}`)
  put(area, rect.columns - widthOf(note), 0, note, { fg: theme.error })
  frame.cursor = { x: rect.x + end, y: rect.y }
}
