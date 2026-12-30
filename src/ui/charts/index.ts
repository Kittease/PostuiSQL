// The charts, by type. Each draws in the area it is given, at any size.
import { truncate } from "tui"
import type { ChartType } from "../../core/index.ts"
import { type Area, put, putMessage } from "../draw.ts"
import { drawBars, drawStackedBars } from "./bar.ts"
import type { ChartData } from "./data.ts"
import { drawAreas, drawLines } from "./line.ts"
import { drawShares } from "./shares.ts"
import { drawTable } from "./table.ts"
import { drawTile } from "./tile.ts"

export { type ChartData, chartData, type Series } from "./data.ts"

/** A type of chart. Each has its own file and its line in `chartKinds`. */
export interface ChartKind {
  readonly type: ChartType
  /** Draws the numbers. Returns false, having drawn nothing, when the area is too small. */
  draw: (area: Area, data: ChartData) => boolean
}

/** Every type that can be drawn. */
export const chartKinds: readonly ChartKind[] = [
  { type: "bar", draw: drawBars },
  { type: "stacked-bar", draw: drawStackedBars },
  { type: "hbar-stacked", draw: drawShares },
  { type: "line", draw: drawLines },
  { type: "area", draw: drawAreas },
  { type: "value", draw: drawTile },
  { type: "table", draw: drawTable },
]

/** Draws a chart, or says why it cannot be drawn. */
export function drawChart(area: Area, type: ChartType, data: ChartData): void {
  const kind = chartKinds.find((one) => one.type === type)
  if (data.problem !== null) {
    putMessage(area, data.problem)
  } else if (kind === undefined) {
    putMessage(area, `Charts of type ${type} cannot be drawn yet. Choose another type.`)
  } else if (!kind.draw(area, data)) {
    put(area, 0, 0, truncate("too small", area.rect.columns), { fg: area.theme.muted })
  }
}
