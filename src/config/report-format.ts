// The content of a report file: what its TOML means, and how a changed report is written back.
//
// A mistake never hides the rest of the report. What decides the content of a block makes the block
// left out, anything else is ignored. Both are reported, and both stay in the file when it is saved.
import type {
  BlockSource,
  ChartSpec,
  ConfigProblem,
  Loaded,
  Report,
  ReportBlock,
  ReportParam,
  Scope,
  ScopedRef,
} from "../core/index.ts"
import { isInside } from "./scoped-files.ts"
import { chartTypes, isDecimals, missingSetting } from "./snippet-header.ts"
import { formatInline, formatKey, isTable } from "./toml/format.ts"
import { parseToml, TomlList, type TomlTable, type TomlValue } from "./toml/parse.ts"
import { patchToml, reorderTomlTables } from "./toml/patch.ts"

/** Something wrong in a report. */
interface Mistake {
  /** Such as `blocks[2].query`, with blocks counted from 1. */
  readonly key: string
  /** A sentence for the user, without the name of the file. */
  readonly message: string
  /** What happens because of it, as a sentence. */
  readonly effect: string
}

/** An item of `blocks` as it is written, and what it means: null when it is left out. */
interface FileBlock {
  readonly written: TomlValue
  readonly block: ReportBlock | null
}

interface FileReport {
  readonly report: Report
  readonly blocks: readonly FileBlock[]
  readonly mistakes: readonly Mistake[]
}

const reportKeys = ["title", "refresh", "params", "blocks"]
const blockKeys = ["title", "query", "sql", "type", "x", "y", "series", "decimals", "row", "width"]
const ignored = "It is ignored."
const leftOut = "The block is left out."

const duration = /^([0-9]{1,6})(s|m|h)$/
const maxRefreshSeconds = 24 * 60 * 60
// The same names as the `:name` tokens of the SQL tokenizer.
const paramName = /^[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*$/
const snippetPath = /^queries\/(.+)\.sql$/

/**
 * Reads the text of a report. Throws a `TomlError` when it is not valid TOML.
 *
 * @param snippets the names of the snippets that exist. A block that uses another one is reported
 *   and stays in the report.
 */
export function parseReport(
  { scope, name }: ScopedRef,
  text: string,
  file: string,
  snippets: ReadonlySet<string>,
): Loaded<Report> {
  const { report, blocks, mistakes } = readReport(scope, name, parseToml(text, file))
  const missing: Mistake[] = []
  for (const [index, { block }] of blocks.entries()) {
    if (block !== null && block.source.kind === "snippet" && !snippets.has(block.source.name)) {
      const path = pathOfSnippet(block.source.name)
      missing.push({
        key: `blocks[${index + 1}].query`,
        message: `${nameOfBlock(index, block.title)} uses ${path}, which does not exist. Check the path, capital letters included.`,
        effect: "The other blocks still work.",
      })
    }
  }
  const problems = [...mistakes, ...missing].map(
    ({ key, message, effect }): ConfigProblem => ({
      file,
      line: null,
      key,
      message: `${file}: ${message} ${effect}`,
    }),
  )
  return { value: report, problems }
}

/**
 * Returns the text of a report file changed so that it holds `next`. Only what changed is
 * rewritten: comments, unknown keys and blocks with a mistake stay. An empty `text` gives a new
 * file. Throws when `text` is not valid TOML or when `next` could not be read back.
 */
export function patchReport(text: string, next: Report, file: string): string {
  const mistake = readReport(next.scope, next.name, formatReport(next)).mistakes[0]
  if (mistake !== undefined) {
    throw new Error(`The report ${next.name} cannot be saved. ${mistake.message}`)
  }
  const names = next.params.map((param) => param.name)
  const repeated = names.find((name, index) => names.indexOf(name) !== index)
  if (repeated !== undefined) {
    throw new Error(
      `The report ${next.name} cannot be saved. The parameter ${repeated} is given twice.`,
    )
  }

  const written = parseToml(text, file)
  if (Object.keys(written).length === 0) {
    return patchToml(text, formatReport(next), file)
  }
  const { report: current, blocks } = readReport(next.scope, next.name, written)
  const values: TomlTable = { ...written }
  const title = titleOr(next.title, next.name)
  if (title !== current.title) {
    values.title = title
  }
  if (next.refreshSeconds !== current.refreshSeconds) {
    setOrDelete(
      values,
      "refresh",
      next.refreshSeconds === null ? undefined : formatDuration(next.refreshSeconds),
    )
  }
  if (!sameParams(current.params, next.params)) {
    if (written.params !== undefined && !isTable(written.params)) {
      throw new Error(`${file}: params must be a [params] section. Correct it before you save.`)
    }
    setOrDelete(values, "params", patchParams(written.params ?? {}, current.params, next.params))
  }
  if (!sameBlocks(current.blocks, next.blocks)) {
    if (written.blocks !== undefined && !(written.blocks instanceof TomlList)) {
      throw new Error(`${file}: each block must start with [[blocks]]. Correct it before you save.`)
    }
    const { items, kept } = patchBlocks(blocks, next.blocks)
    setOrDelete(values, "blocks", items.length === 0 ? undefined : new TomlList(items))
    // First, so that the comments of a block that moves go with it.
    return patchToml(reorderTomlTables(text, "blocks", kept, file), values, file)
  }
  return patchToml(text, values, file)
}

function setOrDelete(table: TomlTable, key: string, value: TomlValue | undefined): void {
  if (value === undefined) {
    delete table[key]
  } else {
    table[key] = value
  }
}

// Reading

function readReport(scope: Scope, name: string, table: TomlTable): FileReport {
  const mistakes: Mistake[] = []
  const ignore = (path: string[], message: string) => {
    const key = formatKey(path)
    mistakes.push({ key, message: `${key} ${message}`, effect: ignored })
  }
  for (const key of Object.keys(table)) {
    if (!reportKeys.includes(key)) {
      ignore([key], `is not known. The keys of a report are ${reportKeys.join(", ")}.`)
    }
  }

  let title = ""
  if (typeof table.title === "string") {
    title = table.title
  } else if (table.title !== undefined) {
    ignore(["title"], "must be text in quotes.")
  }

  let refreshSeconds: number | null = null
  if (table.refresh !== undefined) {
    refreshSeconds = parseDuration(table.refresh)
    if (refreshSeconds === null) {
      ignore(["refresh"], 'must be a time from "1s" to "24h", such as "60s", "5m" or "1h".')
    }
  }

  // scriptc cannot loop over a property that a condition has narrowed, hence the two constants.
  const defaults = table.params
  const params: ReportParam[] = []
  if (isTable(defaults)) {
    for (const [param, value] of Object.entries(defaults)) {
      if (!paramName.test(param)) {
        ignore(["params", param], "must be a name made of letters, digits and _.")
      } else if (typeof value === "object") {
        ignore(["params", param], "must be text in quotes, a number, true or false.")
      } else {
        params.push({ name: param, value: String(value) })
      }
    }
  } else if (defaults !== undefined) {
    ignore(["params"], "must be a section that starts with [params].")
  }

  const list = table.blocks
  const blocks: FileBlock[] = []
  if (list instanceof TomlList) {
    for (const [index, written] of list.items.entries()) {
      blocks.push({ written, block: readBlock(written, index, mistakes) })
    }
  } else if (list !== undefined) {
    ignore(["blocks"], "must be a list: start each block with [[blocks]].")
  }

  const report: Report = {
    scope,
    name,
    title: titleOr(title, name),
    refreshSeconds,
    params,
    blocks: blocks.flatMap(({ block }) => (block === null ? [] : [block])),
  }
  return { report, blocks, mistakes }
}

/** Reads one block. Returns null after a mistake that leaves nothing sensible to draw. */
function readBlock(written: TomlValue, index: number, mistakes: Mistake[]): ReportBlock | null {
  const table = isTable(written) ? written : {}
  const title = typeof table.title === "string" ? table.title : ""
  const subject = nameOfBlock(index, title)
  const report = (key: string | null, message: string, effect: string) => {
    const place = `blocks[${index + 1}]`
    mistakes.push({
      key: key === null ? place : `${place}.${formatKey([key])}`,
      message: `${subject} ${message}`,
      effect,
    })
  }
  if (!isTable(written)) {
    report(null, "must be a section that starts with [[blocks]].", leftOut)
    return null
  }

  for (const key of Object.keys(table)) {
    if (!blockKeys.includes(key)) {
      const known = `The keys of a block are ${blockKeys.join(", ")}.`
      report(key, `has ${formatKey([key])}, which is not known. ${known}`, ignored)
    }
  }
  if (table.title !== undefined && typeof table.title !== "string") {
    report("title", "has a title that is not text in quotes.", ignored)
  }
  const position = (key: "row" | "width"): number => {
    const value = table[key]
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1) {
      return value
    }
    if (value !== undefined) {
      report(key, `has a ${key} that is not a whole number from 1.`, "1 is used.")
    }
    return 1
  }
  const row = position("row")
  const width = position("width")

  const leaveOut = (key: string | null, message: string) => report(key, message, leftOut)
  const source = readSource(table, leaveOut)
  let decimals: number | null = null
  if (typeof table.decimals === "number" && isDecimals(table.decimals)) {
    decimals = table.decimals
  } else if (table.decimals !== undefined) {
    report("decimals", "has decimals that are not a whole number from 0 to 9.", ignored)
  }
  const chart = readChart(table, decimals, leaveOut)
  return source === null || chart === null ? null : { title, source, chart, row, width }
}

function readSource(
  { query, sql }: TomlTable,
  leaveOut: (key: string | null, message: string) => void,
): BlockSource | null {
  if (query !== undefined && sql !== undefined) {
    leaveOut(null, "has both query and sql. Keep only one of them.")
    return null
  }
  if (sql !== undefined) {
    if (typeof sql !== "string" || sql.trim() === "") {
      leaveOut("sql", "has an sql that is not a statement in quotes.")
      return null
    }
    return { kind: "sql", sql }
  }
  if (query === undefined) {
    leaveOut(
      null,
      'has neither query nor sql. Add query = "queries/<name>.sql" for a snippet, or sql = "SELECT ...".',
    )
    return null
  }
  const name = typeof query === "string" ? snippetPath.exec(query)?.[1] : undefined
  if (name === undefined || !isInside(name)) {
    leaveOut(
      "query",
      'has a query that is not the path of a snippet, such as "queries/sales/revenue.sql".',
    )
    return null
  }
  return { kind: "snippet", name }
}

function readChart(
  table: TomlTable,
  decimals: number | null,
  leaveOut: (key: string | null, message: string) => void,
): ChartSpec | null {
  const types = `Use one of ${chartTypes.join(", ")}.`
  if (table.type === undefined) {
    leaveOut("type", `has no type. ${types}`)
    return null
  }
  const type = chartTypes.find((known) => known === table.type)
  if (type === undefined) {
    leaveOut("type", `has the type ${formatInline(table.type)}, which is not known. ${types}`)
    return null
  }

  let isRight = true
  const column = (key: "x" | "series"): string | null => {
    const value = table[key]
    if (isColumn(value)) {
      return value
    }
    if (value !== undefined) {
      leaveOut(key, `has ${key} that is not the name of a column in quotes.`)
      isRight = false
    }
    return null
  }
  const x = column("x")
  const series = column("series")
  const y: string[] = []
  const { y: given } = table
  const columns = given instanceof TomlList ? given.items : given === undefined ? [] : [given]
  for (const value of columns) {
    if (isColumn(value)) {
      y.push(value)
    }
  }
  if (y.length < columns.length) {
    leaveOut("y", 'has y that is not a list of columns, such as ["revenue", "cost"].')
    isRight = false
  }
  if (!isRight) {
    return null
  }

  const chart: ChartSpec = { type, x, y, series, decimals }
  const missing = missingSetting(chart)
  if (missing !== null) {
    const example = missing === "x" ? 'x = "month"' : 'y = ["revenue"]'
    leaveOut(missing, `needs ${missing} to draw a ${type}, such as ${example}.`)
    return null
  }
  return chart
}

function isColumn(value: TomlValue | undefined): value is string {
  return typeof value === "string" && value !== ""
}

function nameOfBlock(index: number, title: string): string {
  return title.trim() === "" ? `Block ${index + 1}` : `Block ${index + 1} (${title.trim()})`
}

function titleOr(title: string, name: string): string {
  return title.trim() === "" ? name : title
}

/** Reads `90s`, `5m` or `1h`. Returns null for anything else, and for a time out of range. */
function parseDuration(value: TomlValue): number | null {
  const match = typeof value === "string" ? duration.exec(value) : null
  const unit = match?.[2] === "h" ? 3600 : match?.[2] === "m" ? 60 : 1
  const seconds = Number(match?.[1] ?? 0) * unit
  return seconds >= 1 && seconds <= maxRefreshSeconds ? seconds : null
}

// Writing

function formatDuration(seconds: number): string {
  if (seconds > 0 && seconds % 3600 === 0) {
    return `${seconds / 3600}h`
  }
  return seconds > 60 && seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`
}

/** Writes a whole report, as in a new file. */
function formatReport(report: Report): TomlTable {
  const table: TomlTable = { title: titleOr(report.title, report.name) }
  if (report.refreshSeconds !== null) {
    table.refresh = formatDuration(report.refreshSeconds)
  }
  if (report.params.length > 0) {
    table.params = patchParams({}, [], report.params) ?? {}
  }
  if (report.blocks.length > 0) {
    table.blocks = new TomlList(report.blocks.map((block): TomlValue => formatBlock(block)))
  }
  return table
}

function formatBlock({ title, source, chart, row, width }: ReportBlock): TomlTable {
  const table: TomlTable = {}
  if (title !== "") {
    table.title = title
  }
  if (source.kind === "snippet") {
    table.query = pathOfSnippet(source.name)
  } else {
    table.sql = source.sql
  }
  table.type = chart.type
  if (chart.x !== null) {
    table.x = chart.x
  }
  if (chart.y.length > 0) {
    table.y = new TomlList(chart.y.map((column): TomlValue => column))
  }
  if (chart.series !== null) {
    table.series = chart.series
  }
  if (chart.decimals !== null) {
    table.decimals = chart.decimals
  }
  table.row = row
  table.width = width
  return table
}

function pathOfSnippet(name: string): string {
  return `queries/${name}.sql`
}

/** Whether two lists give the same values to the same parameters. */
export function sameParams(a: readonly ReportParam[], b: readonly ReportParam[]): boolean {
  const values = new Map(a.map(({ name, value }) => [name, value]))
  return a.length === b.length && b.every(({ name, value }) => values.get(name) === value)
}

/** Returns `[params]` with other values, or undefined when nothing is left in it. */
function patchParams(
  written: TomlTable,
  current: readonly ReportParam[],
  next: readonly ReportParam[],
): TomlTable | undefined {
  const table: TomlTable = { ...written }
  const values = new Map(current.map(({ name, value }) => [name, value]))
  for (const { name } of current) {
    if (!next.some((param) => param.name === name)) {
      delete table[name]
    }
  }
  for (const { name, value } of next) {
    if (values.get(name) !== value) {
      table[name] = value
    }
  }
  return Object.keys(table).length === 0 ? undefined : table
}

/** Whether two blocks are written the same way. */
export function sameBlock(a: ReportBlock, b: ReportBlock): boolean {
  return formatInline(formatBlock(a)) === formatInline(formatBlock(b))
}

/** Whether two lists have the same blocks in the same order. */
export function sameBlocks(a: readonly ReportBlock[], b: readonly ReportBlock[]): boolean {
  return (
    a.length === b.length &&
    a.every((block, index) => {
      const other = b[index]
      return other !== undefined && sameBlock(block, other)
    })
  )
}

/** Whether a block looks like another one after a change. */
function isVersionOf(a: ReportBlock, b: ReportBlock): boolean {
  const left = formatBlock(a)
  const right = formatBlock(b)
  return (
    (a.title !== "" && a.title === b.title) ||
    (left.sql === right.sql && left.query === right.query)
  )
}

/** The blocks to write. */
interface PatchedBlocks {
  readonly items: readonly TomlValue[]
  /** Where those that were in the file are in it, in the order of `items`. */
  readonly kept: readonly number[]
}

/**
 * Returns the list to write for `next`. A block that was in the file keeps what it says beside the
 * change. One with a mistake stays after the block it followed.
 */
function patchBlocks(current: readonly FileBlock[], next: readonly ReportBlock[]): PatchedBlocks {
  // Where the block of the file goes in `next`, or -1 when it is removed.
  const places = current.map(() => -1)
  for (const matches of [sameBlock, isVersionOf]) {
    for (const [index, block] of next.entries()) {
      if (places.includes(index)) {
        continue
      }
      const at = current.findIndex(
        (item, position) =>
          places[position] === -1 && item.block !== null && matches(item.block, block),
      )
      if (at !== -1) {
        places[at] = index
      }
    }
  }

  const items = next.map((block, index): TomlValue => {
    const item = current[places.indexOf(index)]
    return item === undefined || item.block === null || !isTable(item.written)
      ? formatBlock(block)
      : patchBlock(item.written, item.block, block)
  })
  const wrong: { after: number; position: number; written: TomlValue }[] = []
  let after = -1
  for (const [position, { written, block }] of current.entries()) {
    const place = places[position] ?? -1
    if (block === null) {
      wrong.push({ after, position, written })
    } else if (place !== -1) {
      after = place
    }
  }
  const all: TomlValue[] = []
  const kept: number[] = []
  const addWrong = (index: number) => {
    for (const item of wrong) {
      if (item.after === index) {
        all.push(item.written)
        kept.push(item.position)
      }
    }
  }
  addWrong(-1)
  for (const [index, item] of items.entries()) {
    all.push(item)
    const position = places.indexOf(index)
    if (position !== -1) {
      kept.push(position)
    }
    addWrong(index)
  }
  return { items: all, kept }
}

/** Changes the keys that differ. The others stay as they are written. */
function patchBlock(written: TomlTable, current: ReportBlock, next: ReportBlock): TomlTable {
  const table: TomlTable = { ...written }
  const before = formatBlock(current)
  const now = formatBlock(next)
  for (const key of blockKeys) {
    // Not as a pair: the native build cannot hold a missing value in a list.
    const old = before[key]
    const value = now[key]
    if (value === undefined) {
      if (old !== undefined) {
        delete table[key]
      }
    } else if (old === undefined || formatInline(old) !== formatInline(value)) {
      table[key] = value
    }
  }
  return table
}
