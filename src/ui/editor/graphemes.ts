// Converts between columns, counted in the characters people see (grapheme clusters), and
// indexes in a JavaScript string. The clusters are tui's, so the cursor and the drawing agree.
import { clusterAt, clusterEnd } from "tui"

/** How many grapheme clusters `line` holds. */
export function clusterCount(line: string): number {
  return columnAt(line, line.length)
}

/** The string index where the cluster at `column` starts; the end of `line` when it is shorter. */
export function indexAt(line: string, column: number): number {
  let index = 0
  for (let passed = 0; passed < column && index < line.length; passed++) {
    index = clusterEnd(clusterAt(line, index))
  }
  return index
}

/** The column of the cluster that contains the string index `index`. */
export function columnAt(line: string, index: number): number {
  let column = 0
  let end = 0
  while (end < line.length) {
    end = clusterEnd(clusterAt(line, end))
    if (end > index) {
      break
    }
    column++
  }
  return column
}
