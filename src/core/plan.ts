// How a server runs a statement, whatever the engine.
import type { Value } from "./result.ts"

/** A property of a plan as the server names it, such as `Hash Cond`, with its value as text. */
export interface PlanDetail {
  readonly name: string
  readonly value: string
}

/**
 * How the planner was wrong about the rows of a node, by more than a factor of 10: it expected too
 * few (`under`) or too many (`over`).
 */
export type Misestimate = "under" | "over"

/**
 * One step of a plan. What was measured is null when the statement was only planned, and what the
 * engine does not tell is null too: SQLite gives no cost, for example.
 */
export interface PlanNode {
  /** The position in the plan, read from top to bottom. The root is 0. */
  readonly id: number
  /**
   * What it does and to what, as a user of the engine reads it: `Seq Scan on orders o`. It can hold
   * any character, since the names of tables do.
   */
  readonly label: string
  /** As the server names it, such as `Seq Scan`. */
  readonly type: string
  /** The table it reads or writes, without its schema. */
  readonly relation: string | null
  /** The name of that table in the query. */
  readonly alias: string | null
  readonly index: string | null
  /** Set on the top node of a sub-query, such as `CTE paid`, `InitPlan 1` or `SubPlan 2`. */
  readonly subplan: string | null
  /** In the unit of the planner, for the first row and for all of them, children included. */
  readonly startupCost: number | null
  readonly totalCost: number | null
  /** For one loop, and for one process in the parallel part of a plan. */
  readonly estimatedRows: number | null
  /** The average of all loops, to compare with `estimatedRows`. */
  readonly actualRows: number | null
  /** How many times it ran, in all processes together. 0 means it was never needed. */
  readonly loops: number | null
  /**
   * Milliseconds spent in this node and those below, for all loops. In the parallel part of a plan
   * it is the average of the processes, so that it compares with the time that passed.
   */
  readonly inclusiveMs: number | null
  /** Milliseconds spent in this node alone. */
  readonly exclusiveMs: number | null
  /** True for the node with the largest `exclusiveMs`, and only that one. */
  readonly slowest: boolean
  readonly misestimate: Misestimate | null
  /** Every other property, in the order of the server: conditions, sort keys, buffers... */
  readonly details: readonly PlanDetail[]
  readonly children: readonly PlanNode[]
}

/** The plan of one query. */
export interface QueryPlan {
  readonly root: PlanNode
  /** Null when the engine does not tell. */
  readonly planningMs: number | null
  /** Includes what no node counts, such as triggers. Null when nothing was measured. */
  readonly executionMs: number | null
  /** Every other property: triggers, settings, buffers used by the planner... */
  readonly details: readonly PlanDetail[]
}

/** How to read a plan. */
export interface ReadPlanOptions {
  /** Runs the statement to measure it, then undoes it, instead of only planning it. */
  readonly analyze: boolean
  /** The values of the parameters, in the order they are sent. The plan is the one for them. */
  readonly params?: readonly Value[]
  /** Aborting it cancels the statement. The transaction of the user stays open. */
  readonly signal?: AbortSignal | undefined
}

/** A plan as the server sent it, and what was read in it. */
export interface ReadPlan {
  /** The answer of the server, unchanged. */
  readonly text: string
  /** One for each query: a rewrite rule can make several of a statement, or none. */
  readonly plans: readonly QueryPlan[]
}
