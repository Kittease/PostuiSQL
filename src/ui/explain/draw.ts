// Draws a plan: its total, then a row for each node with a bar, its time and its rows.
import { type Rect, type StyleInput, truncate, widthOf } from "tui"
import { visible } from "../../core/index.ts"
import { formatNumber } from "../charts/numbers.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { put, putMessage } from "../draw.ts"
import { engineOfSession } from "../engine.ts"
import type { PanelArea } from "../panel.ts"
import type { ShownPlan } from "./explain.state.ts"
import { canMeasure } from "./measuring.ts"
import {
  amountOf,
  figuresOf,
  type PlanFigures,
  type PlanRow,
  rowCountsOf,
  totalCostOf,
  totalMs,
  totalPlanningMs,
  writeMs,
} from "./plan-rows.ts"

/** Where the columns are. A column without room, or that no node has anything for, has no width. */
interface Columns {
  readonly label: number
  readonly bar: number
  readonly barWidth: number
  /** The column after the time or the cost, or 0 without them. */
  readonly amountEnd: number
  /** The column after the rows, or 0 without them. */
  readonly rowsEnd: number
}

/** The widest time, `1000.0 ms`, with its mark. */
const amountWidth = 10
/** The widest rows, `99.9k→99.9k`, with their mark. */
const countsWidth = 12
const gap = 1

/** The least a label gets before a column of numbers is left out. */
const minLabel = 16

/** Written before what they are about: the meaning never relies on the colour alone. */
const slowestMark = "*"
const misestimateMark = "!"

function columnsOf(width: number, figures: PlanFigures): Columns {
  const hasAmount = figures.amount !== null
  const counts = gap + countsWidth
  const amount = hasAmount ? gap + amountWidth : 0
  const barWidth = Math.max(6, Math.min(24, Math.floor(width / 8)))
  const showsCounts = figures.counts && width >= minLabel + amount + counts
  const amountEnd = showsCounts ? width - counts : width
  const barEnd = amountEnd - amount
  const showsBar = hasAmount && barEnd >= minLabel + gap + barWidth
  const bar = showsBar ? barEnd - barWidth : barEnd
  return {
    label: Math.max(0, showsBar ? bar - gap : barEnd),
    bar,
    barWidth: showsBar ? barWidth : 0,
    amountEnd: hasAmount ? amountEnd : 0,
    rowsEnd: showsCounts ? width : 0,
  }
}

/** Writes a text that ends before a column. */
function putRight(
  area: RowArea | PanelArea,
  end: number,
  row: number,
  text: string,
  style: StyleInput,
): void {
  put(area, end - widthOf(text), row, text, style)
}

/** The cells of a bar for a part of the whole. What is not zero has at least one. */
function cellsOf(part: number, width: number): number {
  return part <= 0 ? 0 : Math.max(1, Math.round(part * width))
}

/** Draws the part of a bar that is of the node itself. Returns the column after it. */
function putOwn(
  area: RowArea | PanelArea,
  column: number,
  row: number,
  cells: number,
  slowest: boolean,
): number {
  const { theme } = area
  return put(area, column, row, "█".repeat(cells), { fg: slowest ? theme.error : theme.focus })
}

/** Draws the part of a bar that is of the nodes below. Returns the column after it. */
function putBelow(area: RowArea | PanelArea, column: number, row: number, cells: number): number {
  return put(area, column, row, "░".repeat(cells), { fg: area.theme.muted })
}

const ownWord = " own "
const belowWord = " below"
/** The columns of the legend of the bars: a cell of each part, before its word. */
const legendWidth = 1 + widthOf(ownWord) + 1 + widthOf(belowWord)
/** The title of the nodes, and the columns before the legend: with one, they read as one sentence. */
const nodeTitle = "Node"
const legendGap = 2

/** Says what the parts of the bars are, with a cell of each drawn as in the bars. */
function drawLegend(area: PanelArea, column: number, row: number): void {
  const word = { fg: area.theme.muted }
  const afterOwn = put(area, putOwn(area, column, row, 1, false), row, ownWord, word)
  put(area, putBelow(area, afterOwn, row, 1), row, belowWord, word)
}

/**
 * The columns before a label. Past half of the room, the depth is a number instead: the names of the
 * deepest nodes must stay readable.
 */
function indentOf(depth: number, room: number): string {
  const most = Math.floor(room / 2)
  const wanted = depth * 2
  return wanted <= most ? " ".repeat(wanted) : `${depth}› `.padStart(most)
}

function drawNode(row: RowArea, { node, depth, all, own }: PlanRow, figures: PlanFigures): void {
  const { theme, rect } = row
  const { label, bar, barWidth, amountEnd, rowsEnd } = columnsOf(rect.columns, figures)
  const { slowest, misestimate, loops } = node
  const never = loops === 0
  const indent = indentOf(depth, label)
  put(row, 0, 0, indent, { fg: theme.muted })
  const strong: StyleInput = slowest ? { fg: theme.error, bold: true } : {}
  putLabel(row, indent.length, label - indent.length, never ? { fg: theme.muted } : strong)
  if (barWidth > 0) {
    const cells = cellsOf(all, barWidth)
    const full = Math.min(cells, cellsOf(own, barWidth))
    putBelow(row, putOwn(row, bar, 0, full, slowest), 0, cells - full)
  }
  if (amountEnd > 0) {
    // A cost has no place in a column of times.
    const isUnknown = figures.amount === "time" && node.inclusiveMs === null && !never
    const amount = `${slowest ? slowestMark : ""}${isUnknown ? "" : amountOf(node)}`
    putRight(row, amountEnd, 0, amount, never ? { fg: theme.muted } : strong)
  }
  if (rowsEnd > 0) {
    const wrong = misestimate !== null
    const counts = `${wrong ? misestimateMark : ""}${rowCountsOf(node)}`
    putRight(row, rowsEnd, 0, counts, wrong ? { fg: theme.warning, bold: true } : {})
  }
}

/** What the plan is about, then what the columns are. */
function drawHeading(
  area: PanelArea,
  { sql, analyzed, rows }: ShownPlan,
  figures: PlanFigures,
): void {
  const { theme, rect } = area
  const time = totalMs(rows)
  const cost = totalCostOf(rows)
  const planning = totalPlanningMs(rows)
  const how = analyzed ? "Measured" : "Only planned"
  const total =
    time !== null
      ? `Total ${writeMs(time)}`
      : cost !== null
        ? `Total cost ${formatNumber(cost, 2)}`
        : null
  let column = put(area, 0, 0, total ?? how, { bold: true })
  let more = ""
  if (!analyzed) {
    more = total === null ? "" : " · only planned"
  } else if (planning !== null) {
    more = ` · planning ${writeMs(planning)}`
  }
  column = put(area, column, 0, truncate(more, Math.max(0, rect.columns - column)), {
    fg: theme.muted,
  })
  const statement = visible(sql.replace(/\s+/g, " "))
  const room = rect.columns - column - 3
  if (room > 0) {
    put(area, column, 0, ` · ${truncate(statement, room)}`, { fg: theme.muted })
  }
  const { label, barWidth, amountEnd, rowsEnd } = columnsOf(rect.columns, figures)
  const muted = { fg: theme.muted }
  put(area, 0, 1, nodeTitle, muted)
  // Beside the bars: above them, its cells touch those of the first one and look like a part of it.
  const legend = label - legendWidth
  if (barWidth > 0 && legend >= widthOf(nodeTitle) + legendGap) {
    drawLegend(area, legend, 1)
  }
  if (amountEnd > 0) {
    putRight(area, amountEnd, 1, figures.amount === "time" ? "Time" : "Cost", muted)
  }
  if (rowsEnd > 0) {
    putRight(area, rowsEnd, 1, analyzed ? "plan→actual" : "Rows", muted)
  }
}

/** The rows of the panel that the heading takes, above the list. */
export const headingRows = 2

/** Draws the content of the Explain tab. */
export function drawExplain(area: PanelArea): void {
  const { frame, theme, rect, state, focused } = area
  const { shown, list } = state.explain
  if (shown === null) {
    const planning =
      "No plan yet. :explain shows how the server would run the statement of the SQL panel."
    const measuring = ":explain analyze runs it, measures each step, then undoes what it changed."
    const isMeasured = canMeasure(engineOfSession(state.session))
    putMessage(area, isMeasured ? `${planning} ${measuring}` : planning)
    return
  }
  if (shown.rows.length === 0) {
    putMessage(area, "There is no plan: a rule of the database replaces this statement by nothing.")
    return
  }
  const figures = figuresOf(shown.rows)
  drawHeading(area, shown, figures)
  const { x, y, columns, rows } = rect
  const below: Rect = {
    x,
    y: y + headingRows,
    columns,
    rows: Math.max(0, rows - headingRows),
  }
  drawList({ frame, theme, rect: below }, list, {
    focused,
    empty: "",
    drawRow: (row) => {
      const node = shown.rows.at(row.index) ?? null
      if (node !== null) {
        drawNode(row, node, figures)
      }
    },
  })
}
