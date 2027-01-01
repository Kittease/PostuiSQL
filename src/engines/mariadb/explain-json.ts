// Reads the JSON of `EXPLAIN FORMAT=JSON` and `ANALYZE FORMAT=JSON` of MariaDB.
// See https://mariadb.com/docs/server/reference/sql-statements/administrative-sql-statements/analyze-and-explain-statements/analyze-format-json.
import type { PlanDetail, QueryPlan } from "../../core/plan.ts"
import type { PlannedKind } from "../mysql/explain-run.ts"
import { accessOf, PlanFormatError, planOf, type Step } from "../mysql/plan-steps.ts"

type JsonObject = Record<string, unknown>

/** What a plan is the one of. */
export interface Planned {
  readonly kind: PlannedKind
  /** Whether it has a `LIMIT`, which the plan does not say: its steps can then end early. */
  readonly limited: boolean
}

/** The steps that have words of their own. Any other has the name that the server gives it. */
const stepWords: ReadonlyMap<string, string> = new Map([
  ["nested_loop", "Nested loop"],
  ["filesort", "Sort"],
  ["temporary_table", "Temporary table"],
  ["duplicate_removal", "Remove duplicates"],
  ["window_functions_computation", "Window functions"],
  ["union_result", "Union"],
  ["recursive_union", "Recursive union"],
  ["materialized", "Materialize"],
  ["materialization", "Materialize"],
  ["block-nl-join", "Block nested loop"],
])

/** What always is a step, even without one below. */
const steps: ReadonlySet<string> = new Set([...stepWords.keys(), "query_block", "table"])

/** The lists whose items are steps of what has the list. */
const lists: ReadonlySet<string> = new Set(["query_specifications", "sorts", "subqueries"])

/** The properties that have a place of their own in a step. */
const placed: ReadonlySet<string> = new Set([
  ...["select_id", "table_name", "message", "key", "cost", "rows"],
  ...["r_rows", "r_loops", "r_total_time_ms"],
])

/** What needs all the rows below before it gives the first one. */
const readingAll: ReadonlySet<string> = new Set([
  ...["filesort", "temporary_table", "materialized", "materialization"],
])

/** In MariaDB 10.6, the tables of a join have the same key, and `JSON.parse` would keep the last one. */
const repeated = /"(table|block-nl-join)": \{/g

/** The mark that makes these keys differ. */
const mark = /#\d+$/

/** Reads a plan. Throws a `PlanFormatError` when the text is not one. */
export function readJson(text: string, { kind, limited }: Planned): QueryPlan {
  let count = 0
  // No text of the plan can match: a quote is written `\"` in it.
  const distinct = text.replace(repeated, (_, key: string) => {
    count += 1
    return `"${key}#${count}": {`
  })
  let answer: unknown
  try {
    answer = JSON.parse(distinct)
  } catch {
    throw new PlanFormatError("it is not valid JSON")
  }
  const whole = objectOf(answer)
  const block = whole === null ? null : objectOf(whole.query_block)
  if (whole === null || block === null) {
    throw new PlanFormatError("it has no query_block")
  }
  const word = { select: "Select", insert: "Insert", update: "Update", delete: "Delete" }[kind]
  const planning = objectOf(whole.query_optimization)
  return {
    root: planOf(blockStep(block, kind === "select" ? null : word, false, limited)),
    planningMs: planning === null ? null : numberIn(planning, "r_total_time_ms"),
    executionMs: numberIn(block, "r_total_time_ms"),
    details: [],
  }
}

function objectOf(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : null
}

function listOf(value: unknown): unknown[] | null {
  return Array.isArray(value) ? (value as unknown[]) : null
}

function numberIn(source: JsonObject, name: string): number | null {
  const value = source[name]
  return typeof value === "number" ? value : null
}

function textIn(source: JsonObject, name: string): string | null {
  const value = source[name]
  return typeof value === "string" ? value : null
}

/** Whether something holds a step, so that no version hides one behind a name that we do not know. */
function holdsStep(value: unknown): boolean {
  const list = listOf(value)
  if (list !== null) {
    return list.some(holdsStep)
  }
  const source = objectOf(value)
  return (
    source !== null &&
    Object.keys(source).some((key) => steps.has(key.replace(mark, "")) || holdsStep(source[key]))
  )
}

/** What a step is made of: the steps below it, and every other property. */
interface Content {
  readonly below: readonly Step[]
  readonly details: readonly PlanDetail[]
}

/** @param apart whether the time of the steps below is not in the one of this step. */
function contentOf(source: JsonObject, apart: boolean): Content {
  const below: Step[] = []
  const details: PlanDetail[] = []
  const tables: Step[] = []
  for (const marked of Object.keys(source)) {
    const key = marked.replace(mark, "")
    const value = source[marked]
    const list = listOf(value)
    const inner = objectOf(value)
    if (key === "nested_loop" && list !== null) {
      tables.push(...itemsOf(list, apart, false))
    } else if (list !== null && (lists.has(key) || holdsStep(list))) {
      // A sub-query of `EXISTS` ends with its first row.
      below.push(...itemsOf(list, apart, key === "subqueries"))
    } else if (inner !== null && marked !== key) {
      tables.push(stepOf(key, inner, apart, false))
    } else if (inner !== null && (steps.has(key) || holdsStep(inner))) {
      below.push(stepOf(key, inner, apart, false))
    } else if (!placed.has(key)) {
      details.push({ name: key, value: detailText(value) })
    }
  }
  const [only, ...others] = tables
  if (only !== undefined) {
    below.unshift(others.length === 0 ? only : joinOf(tables, apart))
  }
  return { below, details }
}

/** The steps of a list: each item is an object with one of them. */
function itemsOf(list: readonly unknown[], apart: boolean, cut: boolean): Step[] {
  const found: Step[] = []
  for (const item of list) {
    const source = objectOf(item)
    for (const key of source === null ? [] : Object.keys(source)) {
      const inner = objectOf(source?.[key])
      if (inner !== null) {
        found.push(stepOf(key.replace(mark, ""), inner, apart, cut))
      }
    }
  }
  return found
}

/** The tables of a join, in the order they are read: each one for every row of those before. */
function joinOf(tables: readonly Step[], apart: boolean): Step {
  const label = stepWords.get("nested_loop") ?? ""
  return {
    label,
    type: label,
    alias: null,
    index: null,
    subplan: null,
    startupCost: null,
    cost: null,
    estimatedRows: null,
    actualRows: null,
    loops: null,
    ms: null,
    apart,
    cut: false,
    readsAll: false,
    details: [],
    below: tables,
  }
}

function stepOf(key: string, source: JsonObject, apart: boolean, cut: boolean): Step {
  switch (key) {
    case "query_block":
      return blockStep(source, null, apart, cut)
    case "table":
      return tableStep(source, apart, cut)
    default:
      return otherStep(key, source, apart, cut)
  }
}

/**
 * A query. Its cost is only that of reading its tables, without the sub-queries and the tables that
 * are made first, so it is added up from the steps below. Its time has everything.
 */
function blockStep(source: JsonObject, word: string | null, apart: boolean, cut: boolean): Step {
  const { below, details } = contentOf(source, false)
  const id = numberIn(source, "select_id")
  const only = below.at(0)
  // A union is in a block that says nothing.
  if (word === null && id === null && only !== undefined && below.length === 1) {
    return placedAs(only, apart, cut)
  }
  const label = word ?? (id === null ? "Select" : `Select #${id}`)
  return {
    label,
    type: label,
    alias: null,
    index: null,
    subplan: id === null || id === 1 ? null : label,
    startupCost: null,
    cost: below.length === 0 ? numberIn(source, "cost") : null,
    estimatedRows: null,
    actualRows: null,
    loops: numberIn(source, "r_loops"),
    ms: numberIn(source, "r_total_time_ms"),
    apart,
    cut,
    readsAll: false,
    details,
    below,
  }
}

/** The same step in the place of the one that only held it. */
function placedAs(step: Step, apart: boolean, cut: boolean): Step {
  return {
    label: step.label,
    type: step.type,
    alias: step.alias,
    index: step.index,
    subplan: step.subplan,
    startupCost: step.startupCost,
    cost: step.cost,
    estimatedRows: step.estimatedRows,
    actualRows: step.actualRows,
    loops: step.loops,
    ms: step.ms,
    apart,
    cut: cut || step.cut,
    readsAll: step.readsAll,
    details: step.details,
    below: step.below,
  }
}

/** A table. Its time and its cost are those of reading it, without what it is made of. */
function tableStep(source: JsonObject, apart: boolean, cut: boolean): Step {
  const { below, details } = contentOf(source, true)
  const table = textIn(source, "table_name")
  const index = textIn(source, "key")
  const access = textIn(source, "access_type")
  // Without a table, the server says why: `Impossible WHERE`.
  const reason = textIn(source, "message") ?? "No table"
  const { type, label } =
    table === null
      ? { type: reason, label: reason }
      : access === null
        ? { type: "Table", label: `Table ${table}` }
        : accessOf(access, table, index, source.using_index === true)
  // The row of a key with a known value is read to plan the statement. It counts as never read.
  const isPlanned = type === "Single row" && source.r_loops === 0
  const loops = isPlanned ? null : numberIn(source, "r_loops")
  return {
    label,
    type,
    // `<derived2>` is not a name of the query.
    alias: table?.startsWith("<") === true ? null : table,
    index,
    subplan: null,
    startupCost: null,
    cost: numberIn(source, "cost"),
    estimatedRows: numberIn(source, "rows"),
    actualRows: numberIn(source, "r_rows") ?? (loops === 0 ? 0 : null),
    loops,
    ms: sumIn(source, ["r_table_time_ms", "r_other_time_ms"], loops),
    apart,
    // The semi-joins that only look for one row.
    cut: cut || source.first_match !== undefined || source.not_exists === true,
    readsAll: false,
    details,
    below,
  }
}

/** Adds up the times of a step. One that never ran took none. */
function sumIn(source: JsonObject, names: readonly string[], loops: number | null): number | null {
  const times = names.flatMap((name) => numberIn(source, name) ?? [])
  return times.length === 0 ? (loops === 0 ? 0 : null) : times.reduce((sum, ms) => sum + ms, 0)
}

function otherStep(key: string, source: JsonObject, apart: boolean, cut: boolean): Step {
  const isJoin = key === "block-nl-join"
  // Sorting one table reads it, and its time has that. A temporary table is made before.
  const readsBelow =
    key === "filesort" && Object.keys(source).some((name) => name.replace(mark, "") === "table")
  // `materialized` only holds what makes the table.
  const inner = key === "materialized" ? objectOf(source.materialization) : null
  const { below, details } = contentOf(inner ?? source, !readsBelow)
  const type = typeOf(key, source)
  const sortKey = textIn(source, "sort_key")
  const loops = numberIn(source, "r_loops")
  return {
    label: key === "filesort" && sortKey !== null ? `${type}: ${sortKey}` : type,
    type,
    alias: null,
    index: null,
    subplan: null,
    startupCost: null,
    cost: numberIn(source, "cost"),
    estimatedRows: numberIn(source, "rows"),
    actualRows: numberIn(source, "r_rows"),
    loops,
    ms: isJoin
      ? sumIn(source, ["r_unpack_time_ms", "r_other_time_ms"], loops)
      : numberIn(source, "r_total_time_ms"),
    apart,
    cut,
    readsAll: readingAll.has(key),
    details,
    below,
  }
}

function typeOf(key: string, source: JsonObject): string {
  // `BNLH` and `BKAH` put the rows in a hash table.
  if (key === "block-nl-join" && (textIn(source, "join_type") ?? "").endsWith("H")) {
    return "Hash join"
  }
  const words = key.replace(/[-_]+/g, " ")
  return stepWords.get(key) ?? `${words.charAt(0).toUpperCase()}${words.slice(1)}`
}

/** Writes lists of texts, such as the columns of an index, with commas, and anything deeper as JSON. */
function detailText(value: unknown): string {
  if (typeof value === "string") {
    return value
  }
  const list = listOf(value)
  return list?.every((item) => typeof item === "string") === true
    ? list.join(", ")
    : JSON.stringify(value)
}
