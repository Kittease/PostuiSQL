// Builds EXPLAIN statements and turns the JSON they return into a tree with the time spent in each
// node. Nothing here talks to the server.
import { type Dialect, RefusedError, type TransactionState } from "../core/index.ts"
import { splitStatements } from "../sql/statements.ts"

/** What to send to get the plan of a statement, in this order. */
export interface ExplainCommands {
  /** Send it first when it is not null. When it fails, send nothing else. */
  readonly before: string | null
  /**
   * Returns one row with one value, the text for `parseExplain`. The explained statement comes
   * last in it, unchanged, so its `$1`, `$2`... still need their values.
   */
  readonly explain: string
  /**
   * Undoes what `explain` changed. When it is not null, send it even if `explain` failed or was
   * cancelled. It can hold two statements, so send it without parameters.
   */
  readonly after: string | null
}

/** How to explain a statement. */
export interface ExplainOptions {
  /** Runs the statement to measure it, instead of only planning it. */
  readonly analyze: boolean
  /** Where the session stands: a transaction opened by the user must survive. */
  readonly transactionState: TransactionState
}

const savepoint = "postuisql_explain"

/**
 * Builds the commands that explain one statement.
 *
 * ANALYZE runs the statement, so it is always undone, even for a SELECT: a function it calls may
 * write. What Postgres never rolls back, such as the values taken from a sequence, stays.
 * A read-only profile is not checked here.
 *
 * Throws a `RefusedError` when `sql` does not hold exactly one statement, or is an EXPLAIN already.
 */
export function explainCommands(
  sql: string,
  options: ExplainOptions,
  dialect: Dialect,
): ExplainCommands {
  const statements = splitStatements(sql, dialect)
  const statement = statements[0]
  if (statement === undefined) {
    throw new RefusedError("There is no statement to explain. Write one, then try again.")
  }
  // EXPLAIN would only apply to the first one, and the others would really run.
  if (statements.length > 1) {
    throw new RefusedError("Only one statement can be explained at a time. Select one of them.")
  }
  if (/^explain\b/i.test(statement.text)) {
    throw new RefusedError("This statement is an EXPLAIN already. Remove that word, or run it.")
  }
  if (!options.analyze) {
    return { before: null, explain: `EXPLAIN (FORMAT JSON) ${statement.text}`, after: null }
  }
  const explain = `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement.text}`
  if (options.transactionState === "idle") {
    return { before: "BEGIN", explain, after: "ROLLBACK" }
  }
  return {
    before: `SAVEPOINT ${savepoint}`,
    explain,
    after: `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`,
  }
}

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

/** One step of a plan. What was measured is null without ANALYZE. */
export interface PlanNode {
  /** The position in the plan, read from top to bottom. The root is 0. */
  readonly id: number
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
  readonly startupCost: number
  readonly totalCost: number
  /** For one loop, and for one process in the parallel part of a plan. */
  readonly estimatedRows: number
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
  readonly planningMs: number | null
  /** Includes what no node counts, such as triggers. Null without ANALYZE. */
  readonly executionMs: number | null
  /** Every other property: triggers, settings, buffers used by the planner... */
  readonly details: readonly PlanDetail[]
}

/** The server sent something that is not a plan as we know it. */
export class PlanFormatError extends Error {
  constructor(reason: string) {
    super(
      `Could not read the plan sent by the server: ${reason}. ` +
        "Run the statement with EXPLAIN in front of it to see its plan as text.",
    )
    this.name = "PlanFormatError"
  }
}

/** A node while its time is being worked out. Nodes refer to each other by position. */
interface Draft {
  type: string
  /** -1 for the root. */
  parent: number
  /** The position after its last descendant: those below it are from its own position to here. */
  end: number
  children: number[]
  relation: string | null
  alias: string | null
  index: string | null
  subplan: string | null
  /** True for a sub-query that runs when its result is first needed: a CTE or an InitPlan. */
  deferred: boolean
  startupCost: number
  totalCost: number
  estimatedRows: number
  actualRows: number | null
  loops: number | null
  inclusiveMs: number | null
  /** `inclusiveMs` minus what was found to belong to other nodes so far. */
  ownMs: number
  misestimate: Misestimate | null
  details: PlanDetail[]
}

/** What a node passes on to those below it. */
interface Surroundings {
  /** The processes that share the work. */
  processes: number
  /** True when a LIMIT stopped asking for rows before the end. */
  cutShort: boolean
}

type JsonObject = Record<string, unknown>

/**
 * Reads the output of `EXPLAIN (FORMAT JSON)`, with or without ANALYZE.
 *
 * There is one plan, except when a rewrite rule turned the statement into several queries or into
 * none. Throws a `PlanFormatError` when the text is not such an output.
 */
export function parseExplain(text: string): QueryPlan[] {
  let output: unknown
  try {
    output = JSON.parse(text)
  } catch {
    throw new PlanFormatError("it is not valid JSON")
  }
  if (!Array.isArray(output)) throw new PlanFormatError("it is not a list")
  const queries: unknown[] = output
  const plans: QueryPlan[] = []
  for (const query of queries) {
    // A command without a plan, such as the NOTIFY of a rule, is only a name.
    if (typeof query !== "string") plans.push(readQuery(asObject(query, "a query")))
  }
  return plans
}

function readQuery(query: JsonObject): QueryPlan {
  const drafts: Draft[] = []
  readNode(drafts, asObject(query.Plan, "Plan"), -1, { processes: 1, cutShort: false })
  chargeDeferred(drafts)
  return {
    root: finishNode(drafts, 0, slowestOf(drafts)),
    planningMs: optionalNumber(query, "Planning Time"),
    executionMs: optionalNumber(query, "Execution Time"),
    details: readDetails(query, queryFields),
  }
}

/** The properties that have their own field, so that `details` does not repeat them. */
const queryFields: ReadonlySet<string> = new Set(["Plan", "Planning Time", "Execution Time"])
const nodeFields: ReadonlySet<string> = new Set([
  "Node Type",
  "Relation Name",
  "Alias",
  "Index Name",
  "Subplan Name",
  "Startup Cost",
  "Total Cost",
  "Plan Rows",
  "Actual Rows",
  "Actual Loops",
  "Actual Total Time",
  "Plans",
])

/** Adds a node and those below it to `drafts`, and returns its position. */
function readNode(
  drafts: Draft[],
  plan: JsonObject,
  parent: number,
  { processes, cutShort }: Surroundings,
): number {
  const type = optionalText(plan, "Node Type")
  if (type === null) throw new PlanFormatError("a node has no Node Type")
  const loops = optionalNumber(plan, "Actual Loops")
  const loopMs = optionalNumber(plan, "Actual Total Time")
  const inclusiveMs = loops === null || loopMs === null ? null : (loopMs * loops) / processes
  const draft: Draft = {
    type,
    parent,
    end: 0,
    children: [],
    relation: optionalText(plan, "Relation Name"),
    alias: optionalText(plan, "Alias"),
    index: optionalText(plan, "Index Name"),
    subplan: optionalText(plan, "Subplan Name"),
    deferred: plan["Parent Relationship"] === "InitPlan",
    startupCost: requiredNumber(plan, "Startup Cost"),
    totalCost: requiredNumber(plan, "Total Cost"),
    estimatedRows: requiredNumber(plan, "Plan Rows"),
    actualRows: loops === null ? null : requiredNumber(plan, "Actual Rows"),
    loops,
    inclusiveMs,
    ownMs: inclusiveMs ?? 0,
    misestimate: null,
    details: readDetails(plan, nodeFields),
  }
  draft.misestimate = misestimateOf(draft, cutShort)
  const position = drafts.length
  drafts.push(draft)

  const childrenCutShort =
    // With fewer rows than its limit, it is the input that ended.
    (type === "Limit" && draft.actualRows !== null && draft.actualRows >= draft.estimatedRows) ||
    (cutShort && !readsAllItsInput(type, plan.Strategy))
  const children: unknown = plan.Plans ?? []
  if (!Array.isArray(children)) throw new PlanFormatError(`Plans of ${type} is not a list`)
  const plans: unknown[] = children
  for (const item of plans) {
    const child = asObject(item, `a node below ${type}`)
    const relationship = child["Parent Relationship"]
    const isSubquery = relationship === "InitPlan" || relationship === "SubPlan"
    const isCte = (optionalText(child, "Subplan Name") ?? "").startsWith("CTE ")
    const at = readNode(drafts, child, position, {
      processes: isGather(type) && !isSubquery ? processes * processesOf(child, loops) : processes,
      cutShort: childrenCutShort && (!isSubquery || isCte),
    })
    draft.children.push(at)
    // Set apart: a deferred sub-query does not always run inside the node it is listed under.
    if (relationship !== "InitPlan") draft.ownMs -= drafts[at]?.inclusiveMs ?? 0
  }
  draft.end = drafts.length
  return position
}

/** Tells whether the node starts processes that each run what is below it. */
function isGather(type: string): boolean {
  return type === "Gather" || type === "Gather Merge"
}

/** Counts the processes that ran the child of a Gather: each runs it once per loop of the Gather. */
function processesOf(child: JsonObject, gatherLoops: number | null): number {
  const loops = optionalNumber(child, "Actual Loops") ?? 0
  return Math.max(1, loops / Math.max(1, gatherLoops ?? 1))
}

/** Tells whether a node needs every row of its input before it returns the first one. */
function readsAllItsInput(type: string, strategy: unknown): boolean {
  if (type === "Aggregate" || type === "SetOp") return strategy !== "Sorted"
  return type === "Sort" || type === "Hash" || type === "Bitmap Heap Scan"
}

function misestimateOf(draft: Draft, cutShort: boolean): Misestimate | null {
  if (draft.actualRows === null || draft.loops === 0) return null
  // The server does not count the rows of these two.
  if (draft.type === "BitmapAnd" || draft.type === "BitmapOr") return null
  // The planner never expects less than one row.
  const estimated = Math.max(1, draft.estimatedRows)
  const actual = Math.max(1, draft.actualRows)
  if (actual > estimated * 10) return "under"
  // A LIMIT that stopped the node early says nothing about the estimate.
  return estimated > actual * 10 && !cutShort ? "over" : null
}

/**
 * Subtracts the time of each deferred sub-query from the nodes it ran in.
 *
 * The server lists a CTE or an InitPlan under the top node of its query, but runs it inside the
 * node that first needs its result, and counts it there.
 */
function chargeDeferred(drafts: Draft[]): void {
  // The readers of a CTE may share its cost in any way, so they take what the InitPlans leave.
  for (const isCte of [false, true]) {
    drafts.forEach((draft, position) => {
      const name = draft.subplan ?? ""
      if (!draft.deferred || name.startsWith("CTE ") !== isCte) return
      let left = draft.inclusiveMs ?? 0
      left = charge(drafts, usersOf(drafts, position, name), left)
      if (left === 0) return
      if (draft.type === "ModifyTable") {
        // The server finishes a write that nobody read to its end after the rest of the query.
        for (let at = draft.parent; at !== -1; at = drafts[at]?.parent ?? -1) {
          const above = drafts[at]
          if (above) above.inclusiveMs = (above.inclusiveMs ?? 0) + left
        }
      } else {
        charge(drafts, possibleUsersOf(drafts, position), left)
      }
    })
  }
}

/** Returns the nodes that mention the result of a deferred sub-query. */
function usersOf(drafts: Draft[], position: number, name: string): number[] {
  const mentions = mentionsOf(name)
  return possibleUsersOf(drafts, position, mentions).sort(
    (a, b) => (drafts[b]?.ownMs ?? 0) - (drafts[a]?.ownMs ?? 0),
  )
}

/** Returns a test for the nodes that use a sub-query, from the name the server gives it. */
function mentionsOf(name: string): (draft: Draft) => boolean {
  if (name.startsWith("CTE ")) {
    const cte = name.slice("CTE ".length)
    return (draft) =>
      draft.type === "CTE Scan" &&
      draft.details.some((detail) => detail.name === "CTE Name" && detail.value === cte)
  }
  // Up to Postgres 16: `InitPlan 1 (returns $0,$1)`, used as `$0`. Later: `(InitPlan 1).col1`.
  const returned = /^(.*) \(returns (.*)\)$/.exec(name)
  const parameters = returned?.[2]?.split(",") ?? []
  return (draft) =>
    draft.details.some((detail) =>
      returned
        ? (detail.value.match(/\$\d+/g) ?? []).some((used) => parameters.includes(used))
        : detail.value.includes(`(${name}).`),
    )
}

/**
 * Returns the nodes that can have run a deferred sub-query, each once and from top to bottom: the
 * one it is listed under and all those below, except its own.
 */
function possibleUsersOf(
  drafts: Draft[],
  position: number,
  accepts: (draft: Draft) => boolean = () => true,
): number[] {
  const own = drafts[position]
  if (!own) return []
  const found = new Set<number>()
  for (let at = own.parent; at < (drafts[own.parent]?.end ?? 0); at += 1) {
    const draft = drafts[at]
    if (!draft || (at >= position && at < own.end) || !accepts(draft)) continue
    // A Gather computes the results its processes need before it starts them.
    let runner = at
    for (let above = at; above >= own.parent; above = drafts[above]?.parent ?? -1) {
      if (isGather(drafts[above]?.type ?? "")) runner = above
    }
    found.add(runner)
  }
  return [...found]
}

/**
 * Takes time away from the first node that has enough of its own, or from several when none has.
 * Returns what is left.
 */
function charge(drafts: Draft[], positions: number[], ms: number): number {
  const enough = positions.find((position) => (drafts[position]?.ownMs ?? 0) >= ms)
  let left = ms
  for (const position of enough === undefined ? positions : [enough]) {
    const draft = drafts[position]
    if (!draft) continue
    const taken = Math.min(left, Math.max(0, draft.ownMs))
    draft.ownMs -= taken
    left -= taken
  }
  return left
}

/** Returns the position of the node with the most time of its own, or -1 without any time. */
function slowestOf(drafts: Draft[]): number {
  let slowest = -1
  let most = 0
  drafts.forEach((draft, position) => {
    if (draft.ownMs > most) {
      slowest = position
      most = draft.ownMs
    }
  })
  return slowest
}

function finishNode(drafts: Draft[], position: number, slowest: number): PlanNode {
  const draft = drafts[position]
  if (!draft) throw new PlanFormatError("a node is missing")
  return {
    id: position,
    type: draft.type,
    relation: draft.relation,
    alias: draft.alias,
    index: draft.index,
    subplan: draft.subplan,
    startupCost: draft.startupCost,
    totalCost: draft.totalCost,
    estimatedRows: draft.estimatedRows,
    actualRows: draft.actualRows,
    loops: draft.loops,
    inclusiveMs: draft.inclusiveMs,
    // The server rounds the time of one loop, so many loops can add up to more than their parent.
    exclusiveMs: draft.inclusiveMs === null ? null : Math.max(0, draft.ownMs),
    slowest: position === slowest,
    misestimate: draft.misestimate,
    details: draft.details,
    children: draft.children.map((child) => finishNode(drafts, child, slowest)),
  }
}

function readDetails(source: JsonObject, fields: ReadonlySet<string>): PlanDetail[] {
  const details: PlanDetail[] = []
  for (const name of Object.keys(source)) {
    if (!fields.has(name)) details.push({ name, value: detailText(source[name]) })
  }
  return details
}

/** Writes lists of texts, such as sort keys, with commas, and anything deeper as JSON. */
function detailText(value: unknown): string {
  if (typeof value === "string") return value
  if (Array.isArray(value)) {
    const items: unknown[] = value
    if (items.every((item) => typeof item === "string")) return items.join(", ")
  }
  return JSON.stringify(value)
}

function asObject(value: unknown, what: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PlanFormatError(`${what} is missing or is not an object`)
  }
  return value as JsonObject
}

function optionalText(source: JsonObject, name: string): string | null {
  const value = source[name]
  if (value === undefined) return null
  if (typeof value !== "string") throw new PlanFormatError(`${name} is not a text`)
  return value
}

function optionalNumber(source: JsonObject, name: string): number | null {
  const value = source[name]
  if (value === undefined) return null
  if (typeof value !== "number") throw new PlanFormatError(`${name} is not a number`)
  return value
}

function requiredNumber(source: JsonObject, name: string): number {
  const value = optionalNumber(source, name)
  if (value === null) throw new PlanFormatError(`a node has no ${name}`)
  return value
}
