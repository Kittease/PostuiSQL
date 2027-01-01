// Reads the two forms in which MySQL gives a plan: the tree of `EXPLAIN FORMAT=TREE`, a step on each
// line, and the table of `EXPLAIN FORMAT=TRADITIONAL`, for the writes that have no tree.
// See https://dev.mysql.com/doc/refman/8.4/en/explain.html.
import type { PlanDetail } from "../../core/plan.ts"
import type { ResultSet } from "../../core/result.ts"
import { accessOf, PlanFormatError, type Step } from "./plan-steps.ts"

/** What MySQL answers for the `UPDATE` or the `DELETE` of one table, which its trees do not know. */
export function hasNoTree(text: string): boolean {
  return /^-> <not executable by iterator executor>\s*$/.test(text)
}

/** The figures of a line of the tree, and what is left of it. */
interface Line {
  readonly label: string
  readonly startupCost: number | null
  readonly cost: number | null
  readonly estimatedRows: number | null
  /** For one loop. */
  readonly loopMs: number | null
  readonly actualRows: number | null
  readonly loops: number | null
}

/** A step while the lines below it are read. */
interface Draft {
  readonly line: Line
  readonly below: Draft[]
}

/** As in `0.35`, `1e+6` and `333e-6`. */
const number = String.raw`\d+(?:\.\d+)?(?:e[+-]?\d+)?`
const planned = new RegExp(
  String.raw`^\((?:cost=(?:(${number})\.\.)?(${number}) ?)?(?:rows=(${number}))?\)$`,
)
const measured = new RegExp(
  String.raw`^\(actual time=${number}\.\.(${number}) rows=(${number}) loops=(\d+)\)$`,
)

const indent = 4

/**
 * Reads the tree of `EXPLAIN FORMAT=TREE`, with or without `ANALYZE`. Throws a `PlanFormatError` when
 * the text is not one.
 */
export function readTree(text: string): Step {
  const tops: Draft[] = []
  /** The last step of each depth, down to the one that was just read. */
  const open: Draft[] = []
  for (const line of linesOf(text)) {
    const spaces = line.length - line.trimStart().length
    const draft: Draft = { line: readLine(line.slice(spaces + "-> ".length)), below: [] }
    const depth = spaces / indent
    open.length = depth
    const among = depth === 0 ? tops : (open.at(-1)?.below ?? tops)
    among.push(draft)
    open.push(draft)
  }
  const [root, ...others] = tops
  if (root === undefined) {
    throw new PlanFormatError("it is empty")
  }
  // The sub-queries of the columns come after the tree, since they run once it has given a row.
  return stepOf(root, false, others)
}

/** The text of each step. The name of a column can hold a line break, and MySQL writes it as it is. */
function linesOf(text: string): string[] {
  const lines: string[] = []
  let deepest = 0
  for (const line of text.trimEnd().split("\n")) {
    const spaces = /^( *)-> /.exec(line)?.[1]?.length ?? -1
    if (spaces >= 0 && spaces % indent === 0 && spaces <= deepest) {
      lines.push(line)
      deepest = spaces + indent
    } else if (lines.length === 0) {
      throw new PlanFormatError("it is not a tree")
    } else {
      lines.push(`${lines.pop() ?? ""}\n${line}`)
    }
  }
  return lines
}

/** Takes the figures from the end of a line: what comes before can have any name in it. */
function readLine(line: string): Line {
  let rest = line.trimEnd()
  let loopMs: number | null = null
  let actualRows: number | null = null
  let loops: number | null = null
  if (rest.endsWith("(never executed)")) {
    rest = rest.slice(0, -"(never executed)".length).trimEnd()
    loopMs = 0
    actualRows = 0
    loops = 0
  } else {
    const at = rest.lastIndexOf("(actual time=")
    const found = at === -1 ? null : measured.exec(rest.slice(at))
    if (found !== null) {
      rest = rest.slice(0, at).trimEnd()
      loopMs = Number(found[1] ?? 0)
      actualRows = Number(found[2] ?? 0)
      loops = Number(found[3] ?? 0)
    }
  }
  // Two spaces come before the figures, which a name may hold as well: the last ones count.
  const at = Math.max(rest.lastIndexOf("  (cost="), rest.lastIndexOf("  (rows="))
  const found = at === -1 ? null : planned.exec(rest.slice(at + 2))
  return {
    label: found === null ? rest : rest.slice(0, at).trimEnd(),
    startupCost: numberOf(found?.[1]),
    cost: numberOf(found?.[2]),
    estimatedRows: numberOf(found?.[3]),
    loopMs,
    actualRows,
    loops,
  }
}

function numberOf(text: string | null | undefined): number | null {
  return text === undefined || text === null || text === "" ? null : Number(text)
}

/** The steps that need every row of what is below before they give the first one. */
const readsAll =
  /^(?:Sort|Aggregate|Hash$|Materialize|Union materialize|Temporary table|Intersect|Except)/

/** @param others the steps to put below it, which its figures leave out. */
function stepOf({ line, below }: Draft, apart: boolean, others: readonly Draft[]): Step {
  const { label, loopMs, loops, actualRows } = line
  const limit = /^Limit(?:\/Offset)?: (\d+)/.exec(label)?.[1]
  return {
    label,
    type: /^.+?(?= on | using |: | \(|$)/.exec(label)?.[0] ?? label,
    // Names are not quoted, so `Table scan on a using b` can be one table.
    alias: null,
    index: null,
    subplan: /^Select #\d+(?= \()/.exec(label)?.[0] ?? null,
    startupCost: line.startupCost,
    cost: line.cost,
    estimatedRows: line.estimatedRows,
    actualRows,
    loops,
    ms: loopMs === null ? null : loopMs * (loops ?? 1),
    apart,
    // With fewer rows than its limit, it is what is below that ended.
    cut: limit !== undefined && reachesLimit(Number(limit), actualRows ?? 0, loops ?? 0),
    readsAll: readsAll.test(label),
    // The end of a long step is cut in a narrow panel.
    details: [{ name: "Step", value: label }],
    below: [
      ...below.map((one) => stepOf(one, false, [])),
      ...others.map((one) => stepOf(one, true, [])),
    ],
  }
}

/** Whether a limit stopped the steps below. Of several loops, we only know how many rows each had. */
function reachesLimit(limit: number, rows: number, loops: number): boolean {
  return loops > 1 ? rows > 0 : rows >= limit
}

/** The columns of the table that have a place of their own in a step. */
const placed: ReadonlySet<string> = new Set(["id", "select_type", "table", "key", "rows"])

/**
 * Reads the table of `EXPLAIN FORMAT=TRADITIONAL` for an `UPDATE` or a `DELETE`: how the rows to
 * change are found, then the sub-queries. It has no cost.
 */
export function readTable({ fields, rows }: ResultSet, writes: string): Step {
  const names = fields.map(({ name }) => name)
  const records = rows.map((row) => new Map(names.map((name, at) => [name, row.at(at) ?? null])))
  const written = records.at(0)
  if (written === undefined) {
    throw new PlanFormatError("it is empty")
  }
  const queries = new Map<string, Step[]>()
  const main: Step[] = []
  for (const record of records) {
    const id = record.get("id") ?? null
    if (id === written.get("id")) {
      main.push(tableStep(record))
      continue
    }
    const kind = (record.get("select_type") ?? "").toLowerCase()
    const query = `${id === null ? "Select" : `Select #${id}`} (${kind})`
    queries.set(query, [...(queries.get(query) ?? []), tableStep(record)])
  }
  const found = [...queries].map(([query, steps]) =>
    groupOf(query, query.slice(0, query.indexOf(" (")), steps),
  )
  const table = written.get("table") ?? null
  return groupOf(table === null ? writes : `${writes} ${table}`, null, [...main, ...found])
}

function groupOf(label: string, subplan: string | null, below: readonly Step[]): Step {
  return {
    label,
    type: subplan ?? label,
    alias: null,
    index: null,
    subplan,
    startupCost: null,
    cost: null,
    estimatedRows: null,
    actualRows: null,
    loops: null,
    ms: null,
    apart: false,
    cut: false,
    readsAll: false,
    details: [],
    below,
  }
}

function tableStep(record: ReadonlyMap<string, string | null>): Step {
  const table = record.get("table") ?? null
  const index = record.get("key") ?? null
  const extra = record.get("Extra") ?? null
  const details: PlanDetail[] = []
  for (const [name, value] of record) {
    if (value !== null && !placed.has(name)) {
      details.push({ name, value })
    }
  }
  const covering = /(?:^|; )Using index(?:;|$)/.test(extra ?? "")
  // Without a table, the last column says why: `Impossible WHERE`.
  const { type, label } =
    table === null
      ? { type: extra ?? "No table", label: extra ?? "No table" }
      : accessOf(record.get("type") ?? "Rows", table, index, covering)
  return {
    label,
    type,
    alias: table,
    index,
    subplan: null,
    startupCost: null,
    cost: null,
    estimatedRows: numberOf(record.get("rows")),
    actualRows: null,
    loops: null,
    ms: null,
    apart: false,
    cut: false,
    readsAll: false,
    details,
    below: [],
  }
}
