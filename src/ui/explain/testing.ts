// Plans for the tests of the Explain tab.
import { computedField, createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import type { PlanNode, QueryPlan, ReadPlan } from "../../core/index.ts"

/** A node as the server writes it, measured unless `loops` is null. */
export interface SampleNode {
  readonly type: string
  readonly ms?: number
  readonly cost?: number
  readonly expected?: number
  readonly rows?: number
  readonly loops?: number | null
  /** Other properties, by the name the server gives them. */
  readonly more?: ReadonlyMap<string, string>
  readonly below?: readonly SampleNode[]
}

function write(node: SampleNode): string {
  const { type, ms = 1, cost = 1, expected = 1, rows = 1, loops = 1 } = node
  const { more = new Map<string, string>(), below = [] } = node
  const parts = [
    `"Node Type": ${JSON.stringify(type)}`,
    ...[...more].map(([name, value]) => `${JSON.stringify(name)}: ${JSON.stringify(value)}`),
    `"Startup Cost": 0, "Total Cost": ${cost}, "Plan Rows": ${expected}`,
  ]
  if (loops !== null) {
    parts.push(`"Actual Total Time": ${ms}, "Actual Rows": ${rows}, "Actual Loops": ${loops}`)
  }
  if (below.length > 0) {
    parts.push(`"Plans": [${below.map(write).join(", ")}]`)
  }
  return `{${parts.join(", ")}}`
}

/** What the server sends for queries with these root nodes. */
export function planText(...roots: readonly SampleNode[]): string {
  return `[${roots.map((root) => `{"Plan": ${write(root)}}`).join(", ")}]`
}

/** A plan as deep as a number of nodes, each with one below. */
export function deepPlan(depth: number): string {
  let node: SampleNode = { type: `Node ${depth}`, ms: 1 }
  for (let level = depth - 1; level > 0; level--) {
    node = { type: `Node ${level}`, ms: depth - level + 1, below: [node] }
  }
  return planText(node)
}

/** Services whose server gives a plan for a statement, measured or not. */
export function servicesWithPlan(sql: string, text: string): FakeServices {
  const services = createFakeServices()
  for (const options of ["ANALYZE, BUFFERS, FORMAT JSON", "FORMAT JSON"]) {
    services.shop.respond(`EXPLAIN (${options}) ${sql}`, {
      fields: [computedField("QUERY PLAN", 114)],
      rows: [[text]],
    })
  }
  return services
}

/** What an engine that is not PostgreSQL may tell of a node. What is left out is not known. */
export interface BareNode {
  readonly label: string
  readonly cost?: number
  readonly expected?: number
  readonly rows?: number
  readonly ms?: number
  readonly below?: readonly BareNode[]
}

/** The plan of an engine that tells no more than what is given. */
export function barePlan(root: BareNode): ReadPlan {
  let id = 0
  const nodeOf = (bare: BareNode): PlanNode => {
    const { label, cost = null, expected = null, rows = null, ms = null, below = [] } = bare
    return {
      id: id++,
      label,
      type: label,
      relation: null,
      alias: null,
      index: null,
      subplan: null,
      startupCost: null,
      totalCost: cost,
      estimatedRows: expected,
      actualRows: rows,
      loops: rows === null && ms === null ? null : 1,
      inclusiveMs: ms,
      exclusiveMs: ms,
      slowest: false,
      misestimate: null,
      details: [],
      children: below.map(nodeOf),
    }
  }
  const plan: QueryPlan = { root: nodeOf(root), planningMs: null, executionMs: null, details: [] }
  return { text: "the plan as the server wrote it", plans: [plan] }
}
