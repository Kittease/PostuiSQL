// Converts between columns, counted in the characters people see (grapheme clusters), and
// indexes in a JavaScript string. The clusters are tui's, so the cursor and the drawing agree.
import { clusterAt, clusterEnd, clusterWidth, widthOf } from "tui"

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

/** How many terminal cells the text before `column` takes. */
export function cellAt(line: string, column: number): number {
  return widthOf(line.slice(0, indexAt(line, column)))
}

/** The column of the cluster drawn over `cell`; the column after the last one when it is shorter. */
export function columnAtCell(line: string, cell: number): number {
  let column = 0
  let index = 0
  let passed = 0
  while (index < line.length) {
    const cluster = clusterAt(line, index)
    passed += clusterWidth(cluster)
    if (passed > cell) {
      break
    }
    index = clusterEnd(cluster)
    column++
  }
  return column
}

/** How many clusters two texts start with in common. */
export function sharedStart(one: string, other: string): number {
  const clusters = clustersOf(one)
  const others = clustersOf(other)
  let same = 0
  while (same < clusters.length && same < others.length && clusters[same] === others[same]) {
    same++
  }
  return same
}

/** The grapheme clusters of `line`, in order. */
export function clustersOf(line: string): string[] {
  const clusters: string[] = []
  let index = 0
  while (index < line.length) {
    const end = clusterEnd(clusterAt(line, index))
    clusters.push(line.slice(index, end))
    index = end
  }
  return clusters
}
