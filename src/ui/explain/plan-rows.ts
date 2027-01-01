// The nodes of a plan as rows, and what they say in words. Nothing here draws.
import { type PlanNode, type QueryPlan, visible } from "../../core/index.ts"
import { formatCompact, formatNumber, formatShort } from "../charts/numbers.ts"
import type { ListItem } from "../components/list.ts"

/** A node of a plan, with what its bar shows. */
export interface PlanRow {
  readonly node: PlanNode
  /** How many nodes it is below. */
  readonly depth: number
  /** The plan it is in. */
  readonly plan: QueryPlan
  /** The time or the cost of the node and of those below, from 0 to 1 for the largest. */
  readonly all: number
  /** The part of it that is of the node itself, on the same scale. */
  readonly own: number
}

/** The rows of some plans and the items of the list that shows them, in the same order. */
export interface PlanRows {
  readonly items: readonly ListItem[]
  /** Null for the title of a query. */
  readonly rows: readonly (PlanRow | null)[]
}

/** What the nodes of some plans have, and so which columns are worth their room. */
export interface PlanFigures {
  /** What the bars and their column show: the time once anything was measured, else the cost. */
  readonly amount: "time" | "cost" | null
  /** Whether a node has rows, expected or read. */
  readonly counts: boolean
}

/** Tells what the nodes have: a figure that none of them has is left out. */
export function figuresOf(rows: readonly (PlanRow | null)[]): PlanFigures {
  const nodes = rows.flatMap((row) => (row === null ? [] : [row.node]))
  const hasCosts = nodes.some(({ totalCost }) => totalCost !== null)
  const isTimed = nodes.some(({ inclusiveMs }) => inclusiveMs !== null)
  return {
    amount: isTimed ? "time" : hasCosts ? "cost" : null,
    counts: nodes.some((node) => node.estimatedRows !== null || node.actualRows !== null),
  }
}

/** Writes milliseconds with the digits that matter: `0.004 ms`, `2.42 ms`, `12.3 ms`, `1.25 s`. */
export function writeMs(ms: number): string {
  if (ms > 0 && ms < 0.0995) {
    return `${ms.toFixed(3)} ms`
  }
  if (ms < 9.995) {
    return `${ms.toFixed(2)} ms`
  }
  return ms < 999.95 ? `${ms.toFixed(1)} ms` : `${formatNumber(ms / 1000, 2)} s`
}

/**
 * Writes a cost with two decimals: `1,234.50`. One below 0.01 keeps the two digits that matter, since
 * some engines count in milliseconds: `0.0028`.
 */
export function writeCost(cost: number): string {
  return cost > 0 && cost < 0.01 ? `${Number(cost.toPrecision(2))}` : formatNumber(cost, 2)
}

/** What a node does and to what, as its engine says it, without what would disturb the terminal. */
export function labelOf({ label }: PlanNode): string {
  return visible(label)
}

function hasTime({ inclusiveMs, children }: PlanNode): boolean {
  return inclusiveMs !== null || children.some(hasTime)
}

/**
 * Adds a node and those below, in the order they are read. `all` and `own` are not on the scale of
 * the bars yet: they are milliseconds, or the cost when no node has a time. Never both: they have no
 * scale in common.
 */
function measure(
  plan: QueryPlan,
  node: PlanNode,
  depth: number,
  isTimed: boolean,
  into: PlanRow[],
): void {
  const { children, inclusiveMs, exclusiveMs, totalCost } = node
  // A node can cost less than what is below, as a LIMIT does.
  const below = children.reduce((sum, child) => sum + (child.totalCost ?? 0), 0)
  const cost = isTimed ? 0 : (totalCost ?? 0)
  const all = inclusiveMs ?? cost
  const own = exclusiveMs ?? Math.max(0, cost - below)
  into.push({ node, depth, plan, all, own })
  for (const child of children) {
    measure(plan, child, depth + 1, isTimed, into)
  }
}

/** Lays out plans as the rows of one list. Several plans each have a title. */
export function rowsOf(plans: readonly QueryPlan[]): PlanRows {
  const items: ListItem[] = []
  const rows: (PlanRow | null)[] = []
  const isTimed = plans.some(({ root }) => hasTime(root))
  const measured = plans.map((plan) => {
    const measures: PlanRow[] = []
    measure(plan, plan.root, 0, isTimed, measures)
    return measures
  })
  const largest = measured.flat().reduce((most, { all }) => Math.max(most, all), 0)
  const scale = largest === 0 ? 1 : largest
  for (const [index, measures] of measured.entries()) {
    if (plans.length > 1) {
      const label = `Query ${index + 1} of ${plans.length}`
      items.push({ id: `${index}`, label, kind: "header", depth: 0 })
      rows.push(null)
    }
    for (const { node, depth, plan, all, own } of measures) {
      // The list does not know the depth: it would indent deep nodes out of the panel.
      items.push({ id: `${index}.${node.id}`, label: labelOf(node), kind: "item", depth: 0 })
      rows.push({ node, depth, plan, all: all / scale, own: Math.min(own, all) / scale })
    }
  }
  return { items, rows }
}

/** The time of the nodes of every plan together, or null when nothing was measured. */
export function totalMs(rows: readonly (PlanRow | null)[]): number | null {
  let total: number | null = null
  for (const row of rows) {
    if (row !== null && row.depth === 0 && row.node.inclusiveMs !== null) {
      total = (total ?? 0) + row.node.inclusiveMs
    }
  }
  return total
}

/** The cost of the plans together, or null when no plan has one. */
export function totalCostOf(rows: readonly (PlanRow | null)[]): number | null {
  let total: number | null = null
  for (const row of rows) {
    if (row !== null && row.depth === 0 && row.node.totalCost !== null) {
      total = (total ?? 0) + row.node.totalCost
    }
  }
  return total
}

/** The time that planning took for every plan together, or null when no plan tells it. */
export function totalPlanningMs(rows: readonly (PlanRow | null)[]): number | null {
  let total: number | null = null
  for (const row of rows) {
    if (row !== null && row.depth === 0 && row.plan.planningMs !== null) {
      total = (total ?? 0) + row.plan.planningMs
    }
  }
  return total
}

/** The time or the cost of a node with those below it, as its column shows it. */
export function amountOf({ inclusiveMs, totalCost, loops }: PlanNode): string {
  if (loops === 0) {
    return "never ran"
  }
  if (inclusiveMs !== null) {
    return writeMs(inclusiveMs)
  }
  if (totalCost === null) {
    return ""
  }
  return totalCost > 0 && totalCost < 0.995 ? writeCost(totalCost) : formatCompact(totalCost)
}

/** The rows the planner expected, then those there were: `7.1k→7.0k`. */
export function rowCountsOf({ estimatedRows, actualRows, loops }: PlanNode): string {
  const expected = estimatedRows === null ? "" : formatCompact(estimatedRows)
  return actualRows === null || loops === 0 ? expected : `${expected}→${formatCompact(actualRows)}`
}

/** How far the planner was from the rows of a node, or null when it was close: `70× more rows...`. */
function misestimateOf({ misestimate, estimatedRows, actualRows }: PlanNode): string | null {
  if (misestimate === null || estimatedRows === null) {
    return null
  }
  const expected = Math.max(1, estimatedRows)
  const actual = Math.max(1, actualRows ?? 0)
  return misestimate === "under"
    ? `${formatCompact(actual / expected)}× more rows than expected`
    : `${formatCompact(expected / actual)}× fewer rows than expected`
}

/** The cost of a node, for the first row and for all of them: `0.00..12.50`. */
function costRangeOf({ startupCost, totalCost }: PlanNode): string {
  const total = totalCost === null ? "" : writeCost(totalCost)
  return startupCost === null ? total : `${writeCost(startupCost)}..${total}`
}

/** The time of a node without those below it, and its part of the total. */
function ownTimeOf({ node, plan }: PlanRow): string {
  const own = node.exclusiveMs ?? 0
  const total = plan.root.inclusiveMs ?? 0
  const share = total === 0 ? "" : ` (${Math.round((own / total) * 100)}%)`
  return `${writeMs(own)}${share}`
}

/** What matters about a node, on one line, for the border of the panel. */
export function summaryOf(row: PlanRow): string {
  const { node } = row
  const { loops, slowest, totalCost, exclusiveMs } = node
  if (loops === null) {
    return totalCost === null ? "" : `cost ${costRangeOf(node)}`
  }
  if (loops === 0) {
    return "this node was never needed"
  }
  const parts: string[] = []
  if (exclusiveMs !== null) {
    parts.push(`${slowest ? "slowest node: " : ""}${ownTimeOf(row)} of its own`)
  }
  const wrong = misestimateOf(node)
  if (wrong !== null) {
    parts.push(wrong)
  }
  if (loops > 1) {
    parts.push(`${formatNumber(loops, 0)} loops`)
  }
  return parts.join(" · ")
}

/** All that is known of a node, a line for each thing. The top node also has the whole query. */
export function describeNode(row: PlanRow): string {
  const { node, plan, depth } = row
  const { estimatedRows, actualRows, loops, inclusiveMs, startupCost, totalCost } = node
  const facts: [name: string, value: string][] = []
  if (loops === 0) {
    facts.push(["Time", "none: this node was never needed"])
  } else if (inclusiveMs !== null) {
    facts.push(["Time", `${writeMs(inclusiveMs)}, ${ownTimeOf(row)} of its own`])
  }
  const expected = estimatedRows === null ? "" : `${formatNumber(estimatedRows, 0)} expected`
  if (actualRows === null || loops === null || loops === 0) {
    if (expected !== "") {
      facts.push(["Rows", expected])
    }
  } else {
    const wrong = misestimateOf(node)
    const average = loops > 1 ? " on average in each loop" : ""
    const read = `${formatShort(actualRows)} read${average}`
    const actual = expected === "" ? read : `${expected}, ${read}`
    facts.push(["Rows", wrong === null ? actual : `${actual}: ${wrong}`])
    facts.push(["Loops", formatNumber(loops, 0)])
  }
  if (totalCost !== null) {
    const total = writeCost(totalCost)
    const first = startupCost === null ? "" : `, ${writeCost(startupCost)} before the first row`
    facts.push(["Cost", `${total}${first}`])
  }
  for (const { name, value } of node.details) {
    facts.push([name, value])
  }
  const lines = facts.map(([name, value]) => `${name}: ${value}`)
  if (depth === 0) {
    const about: string[] = []
    if (plan.planningMs !== null) {
      about.push(`Planning Time: ${writeMs(plan.planningMs)}`)
    }
    if (plan.executionMs !== null) {
      about.push(`Execution Time: ${writeMs(plan.executionMs)}, what no node counts included`)
    }
    about.push(...plan.details.map(({ name, value }) => `${name}: ${value}`))
    if (about.length > 0) {
      lines.push("", "The whole query", ...about)
    }
  }
  return lines.length === 0 ? "Nothing more is known of this node." : lines.join("\n")
}
