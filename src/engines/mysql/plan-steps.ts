// What the plans of MySQL and of MariaDB have in common, once they are read: how the time and the cost
// of the steps add up, which one is the slowest, and where the planner was wrong.
import type { Misestimate, PlanDetail, PlanNode } from "../../core/plan.ts"

/** A step of a plan, as the server gives it. */
export interface Step {
  readonly label: string
  /** What it does, without what it does it to, such as `Table scan`. */
  readonly type: string
  /** The name of its table in the query, when the server tells it apart. */
  readonly alias: string | null
  readonly index: string | null
  /** Set on the top step of a sub-query, such as `Select #2`. */
  readonly subplan: string | null
  readonly startupCost: number | null
  /** Its cost with that of the steps below, without those that are `apart`. */
  readonly cost: number | null
  readonly estimatedRows: number | null
  readonly actualRows: number | null
  readonly loops: number | null
  /** Its milliseconds for all loops, with those of the steps below, without those that are `apart`. */
  readonly ms: number | null
  /** Whether the figures of the step above leave this one out. */
  readonly apart: boolean
  /** Whether it may end before it gave every row, as what is below a `LIMIT`. */
  readonly cut: boolean
  /** Whether it reads all that is below before it gives a row, whatever `cut` says of it. */
  readonly readsAll: boolean
  readonly details: readonly PlanDetail[]
  readonly below: readonly Step[]
}

/** The answer of the server is not a plan as we know it. */
export class PlanFormatError extends Error {
  constructor(reason: string) {
    super(
      `Could not read the plan sent by the server: ${reason}. ` +
        "Run the statement with EXPLAIN in front of it to see its plan.",
    )
    this.name = "PlanFormatError"
  }
}

/** The node of a step, before the slowest one is known. */
interface Finished {
  readonly step: Step
  readonly id: number
  readonly totalCost: number | null
  readonly loops: number | null
  readonly inclusiveMs: number | null
  readonly exclusiveMs: number | null
  readonly misestimate: Misestimate | null
  readonly below: readonly Finished[]
}

/** The tree of a plan, as every engine gives it. */
export function planOf(root: Step): PlanNode {
  const all: Finished[] = []
  const finished = finish(root, false, { next: 0 }, all)
  let slowest = -1
  let most = 0
  for (const { id, exclusiveMs } of all) {
    if (exclusiveMs !== null && exclusiveMs > most) {
      slowest = id
      most = exclusiveMs
    }
  }
  return nodeOf(finished, slowest)
}

/** Adds up what some steps have, or gives null when none has anything. */
function sumOf(values: readonly (number | null)[]): number | null {
  let sum: number | null = null
  for (const value of values) {
    if (value !== null) {
      sum = (sum ?? 0) + value
    }
  }
  return sum
}

/** @param cut whether what is above may stop asking for rows. */
function finish(step: Step, cut: boolean, ids: { next: number }, all: Finished[]): Finished {
  const id = ids.next
  ids.next++
  const isCut = cut || step.cut
  const below = step.below.map((one) => finish(one, isCut && !step.readsAll, ids, all))
  const apart = below.filter((one) => one.step.apart)
  const inclusiveMs = totalOf(
    step.ms,
    apart.map((one) => one.inclusiveMs),
    below.map((one) => one.inclusiveMs),
  )
  const within = sumOf(below.map((one) => (one.step.apart ? null : one.inclusiveMs))) ?? 0
  const loops = loopsOf(step, below)
  const finished: Finished = {
    step,
    id,
    totalCost: totalOf(
      step.cost,
      apart.map((one) => one.totalCost),
      below.map((one) => one.totalCost),
    ),
    loops,
    inclusiveMs,
    // The servers round the time of one loop, so many loops can add up to more than what is above.
    exclusiveMs: inclusiveMs === null ? null : Math.max(0, (step.ms ?? within) - within),
    misestimate: loops === 0 ? null : misestimateOf(step, isCut),
    below,
  }
  all.push(finished)
  return finished
}

/**
 * A figure of a step with all those below: its own, and what it leaves out. Without one, it is that of
 * the steps below: neither server gives any to a step that only groups others.
 */
function totalOf(
  own: number | null,
  apart: readonly (number | null)[],
  below: readonly (number | null)[],
): number | null {
  return own === null ? sumOf(below) : own + (sumOf(apart) ?? 0)
}

/** How many times a step ran. One that only groups others never ran when none of them did. */
function loopsOf({ loops }: Step, below: readonly Finished[]): number | null {
  const ran = below.some((one) => one.loops !== 0)
  if (loops === 0) {
    // MariaDB gives 0 to a union that needs no table of its own, whose queries did run.
    return below.some((one) => (one.loops ?? 0) > 0) ? null : 0
  }
  return loops === null && below.length > 0 && !ran ? 0 : loops
}

function misestimateOf({ estimatedRows, actualRows }: Step, isCut: boolean): Misestimate | null {
  if (estimatedRows === null || actualRows === null) {
    return null
  }
  const estimated = Math.max(1, estimatedRows)
  const actual = Math.max(1, actualRows)
  if (actual > estimated * 10) {
    return "under"
  }
  // A step that was stopped early says nothing about the estimate.
  return estimated > actual * 10 && !isCut ? "over" : null
}

function nodeOf(finished: Finished, slowest: number): PlanNode {
  const { step, id, totalCost, loops, inclusiveMs, exclusiveMs, misestimate, below } = finished
  return {
    id,
    label: step.label,
    type: step.type,
    relation: null,
    alias: step.alias,
    index: step.index,
    subplan: step.subplan,
    startupCost: step.startupCost,
    totalCost,
    estimatedRows: step.estimatedRows,
    actualRows: step.loops === 0 && loops === null ? null : step.actualRows,
    loops,
    inclusiveMs,
    exclusiveMs,
    slowest: id === slowest,
    misestimate,
    details: step.details,
    children: below.map((one) => nodeOf(one, slowest)),
  }
}

/** The words for a way to reach rows, from the names that both servers give it. */
const accesses: ReadonlyMap<string, string> = new Map([
  ["all", "Table scan"],
  ["index", "Index scan"],
  ["range", "Index range scan"],
  ["ref", "Index lookup"],
  ["ref_or_null", "Index lookup, or NULL,"],
  ["eq_ref", "Single-row index lookup"],
  ["const", "Single row"],
  ["system", "Single row"],
  ["index_merge", "Index merge"],
  ["fulltext", "Full-text index search"],
  ["unique_subquery", "Single-row index lookup"],
  ["index_subquery", "Index lookup"],
])

/** How a step reaches the rows of its table, in the words that MySQL has in its trees. */
export interface Access {
  readonly type: string
  readonly label: string
}

/**
 * Tells how a table is read: `Covering index lookup on orders using orders_customer`.
 *
 * @param access the name of the server, such as `ref` or `ALL`.
 * @param covering whether the index has all the columns, so that the table is not read.
 */
export function accessOf(
  access: string,
  table: string,
  index: string | null,
  covering: boolean,
): Access {
  // MariaDB writes `hash_ALL` for what is read into a hash table.
  const words = accesses.get(access.toLowerCase().replace(/^hash_/, "")) ?? access
  const type = covering
    ? words
        .replace(/^Index/, "Covering index")
        .replace(/^Single-row index/, "Single-row covering index")
    : words
  return { type, label: `${type} on ${table}${index === null ? "" : ` using ${index}`}` }
}
