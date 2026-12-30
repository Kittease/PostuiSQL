// Draws a plan: its total, then a row for each node with a bar, its time and its rows.
import { type Rect, type StyleInput, truncate, widthOf } from "tui"
import { visible } from "../../core/index.ts"
import { formatNumber } from "../charts/numbers.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { put, putMessage } from "../draw.ts"
import type { PanelArea } from "../panel.ts"
import type { ShownPlan } from "./explain.state.ts"
import { amountOf, type PlanRow, rowCountsOf, totalMs, writeMs } from "./plan-rows.ts"

/** Where the columns are. A column without room has no width. */
interface Columns {
  readonly label: number
  readonly bar: number
  readonly barWidth: number
  /** The column after the time or the cost. */
  readonly amountEnd: number
  /** The column after the rows. */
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

function columnsOf(width: number): Columns {
  const counts = gap + countsWidth
  const amount = gap + amountWidth
  const barWidth = Math.max(6, Math.min(24, Math.floor(width / 8)))
  const showsCounts = width >= minLabel + amount + counts
  const amountEnd = showsCounts ? width - counts : width
  const barEnd = amountEnd - amount
  const showsBar = barEnd >= minLabel + gap + barWidth
  const bar = showsBar ? barEnd - barWidth : barEnd
  return {
    label: Math.max(0, showsBar ? bar - gap : barEnd),
    bar,
    barWidth: showsBar ? barWidth : 0,
    amountEnd,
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

/**
 * The columns before a label. Past half of the room, the depth is a number instead: the names of the
 * deepest nodes must stay readable.
 */
function indentOf(depth: number, room: number): string {
  const most = Math.floor(room / 2)
  const wanted = depth * 2
  return wanted <= most ? " ".repeat(wanted) : `${depth}› `.padStart(most)
}

function drawNode(row: RowArea, { node, depth, all, own }: PlanRow): void {
  const { theme, rect } = row
  const { label, bar, barWidth, amountEnd, rowsEnd } = columnsOf(rect.columns)
  const { slowest, misestimate, loops } = node
  const never = loops === 0
  const indent = indentOf(depth, label)
  put(row, 0, 0, indent, { fg: theme.muted })
  const strong: StyleInput = slowest ? { fg: theme.error, bold: true } : {}
  putLabel(row, indent.length, label - indent.length, never ? { fg: theme.muted } : strong)
  if (barWidth > 0) {
    const cells = cellsOf(all, barWidth)
    const full = Math.min(cells, cellsOf(own, barWidth))
    const color = slowest ? theme.error : theme.focus
    const after = put(row, bar, 0, "█".repeat(full), { fg: color })
    put(row, after, 0, "░".repeat(cells - full), { fg: theme.muted })
  }
  const amount = `${slowest ? slowestMark : ""}${amountOf(node)}`
  putRight(row, amountEnd, 0, amount, never ? { fg: theme.muted } : strong)
  if (rowsEnd > 0) {
    const wrong = misestimate !== null
    const counts = `${wrong ? misestimateMark : ""}${rowCountsOf(node)}`
    putRight(row, rowsEnd, 0, counts, wrong ? { fg: theme.warning, bold: true } : {})
  }
}

/** What the plan is about, then what the columns are. */
function drawHeading(area: PanelArea, { sql, analyzed, rows }: ShownPlan): void {
  const { theme, rect } = area
  const roots = rows.filter((row) => row?.depth === 0)
  const total = totalMs(rows)
  const planning = roots.reduce((sum, row) => sum + (row?.plan.planningMs ?? 0), 0)
  const cost = roots.reduce((sum, row) => sum + (row?.node.totalCost ?? 0), 0)
  const figures = total === null ? `Total cost ${formatNumber(cost, 2)}` : `Total ${writeMs(total)}`
  let column = put(area, 0, 0, figures, { bold: true })
  const more = analyzed ? ` · planning ${writeMs(planning)}` : " · only planned"
  column = put(area, column, 0, truncate(more, Math.max(0, rect.columns - column)), {
    fg: theme.muted,
  })
  const statement = visible(sql.replace(/\s+/g, " "))
  const room = rect.columns - column - 3
  if (room > 0) {
    put(area, column, 0, ` · ${truncate(statement, room)}`, { fg: theme.muted })
  }
  const { bar, barWidth, amountEnd, rowsEnd } = columnsOf(rect.columns)
  const muted = { fg: theme.muted }
  put(area, 0, 1, "Node", muted)
  const legend = "█own ░below"
  if (barWidth > 0) {
    put(area, bar, 1, legend, muted)
  }
  const unit = analyzed ? "Time" : "Cost"
  if (barWidth === 0 || bar + widthOf(legend) + gap + unit.length <= amountEnd) {
    putRight(area, amountEnd, 1, unit, muted)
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
    putMessage(
      area,
      "No plan yet. :explain shows how the server would run the statement of the SQL panel. " +
        ":explain analyze runs it, measures each step, then undoes what it changed.",
    )
    return
  }
  if (shown.rows.length === 0) {
    putMessage(area, "There is no plan: a rule of the database replaces this statement by nothing.")
    return
  }
  drawHeading(area, shown)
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
        drawNode(row, node)
      }
    },
  })
}
