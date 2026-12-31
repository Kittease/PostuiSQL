// The `-- @title`, `-- @description`, `-- @param` and `-- @chart` lines at the top of a snippet.
// They are comments, so the file still runs in `psql`.
import type { ChartSpec, ChartType, SnippetParam } from "../core/index.ts"
import { endOfBlockComment } from "../sql/tokenizer.ts"

// What a chart cannot be drawn without. The parts of `hbar-stacked` are rows, named by `x`, or the
// `y` columns of a single row.
const chartNeeds: Record<ChartType, readonly ("x" | "y")[]> = {
  bar: ["x", "y"],
  "stacked-bar": ["x", "y"],
  "hbar-stacked": ["y"],
  line: ["x", "y"],
  area: ["x", "y"],
  value: ["y"],
  table: [],
}

/** The chart types that a `-- @chart` line can name. */
export const chartTypes = Object.keys(chartNeeds) as ChartType[]

/** What the header of a snippet says. */
export interface SnippetMetadata {
  readonly title: string | null
  readonly description: string | null
  readonly params: readonly SnippetParam[]
  readonly chart: ChartSpec | null
}

/** A header line that was ignored because it is wrong. */
export interface HeaderProblem {
  /** From 1. */
  readonly line: number
  /** What is wrong, such as `@chart`. */
  readonly key: string
  /** A sentence for the user. */
  readonly message: string
}

/** One line at the top of the file. */
interface HeaderLine {
  text: string
  /** `\n`, `\r\n`, or nothing when the file ends here. */
  lineEnd: string
  /** `title` in `-- @title Orders`, or null for a line that is not metadata. */
  tag: string | null
  /** What follows the tag, without spaces around it. */
  content: string
}

/** A file cut after its last metadata line. Joining the parts gives the file back. */
interface SplitSnippet {
  /** The mark that some Windows editors write first, or nothing. */
  byteOrderMark: string
  lines: HeaderLine[]
  body: string
}

// The order in which new lines are written.
const tags = ["title", "description", "param", "chart"]
const metadataComment = /^--\s*@(\S+)/
const lineBreak = /[\r\n]/
// The same names as the `:name` tokens of the SQL tokenizer.
const paramName = /^[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*(?=[\s=]|$)/

/** Reads the header of a snippet. A wrong line is reported and the others still count. */
export function parseSnippetHeader(text: string): {
  metadata: SnippetMetadata
  problems: HeaderProblem[]
} {
  const problems: HeaderProblem[] = []
  const params: SnippetParam[] = []
  let title: string | null = null
  let description: string | null = null
  let chart: ChartSpec | null = null
  for (const [index, { tag, content }] of splitSnippet(text).lines.entries()) {
    if (tag === null) {
      continue
    }
    const report = (message: string) => {
      problems.push({ line: index + 1, key: `@${tag}`, message })
    }
    const repeated = `There is already a @${tag} line above. Remove one of them.`
    if (tag === "title" || tag === "description") {
      const current = tag === "title" ? title : description
      if (content === "") {
        report(`The @${tag} line has no text. Write the ${tag} after it, or remove the line.`)
      } else if (current !== null) {
        report(repeated)
      } else if (tag === "title") {
        title = content
      } else {
        description = content
      }
    } else if (tag === "param") {
      const param = parseParam(content, report)
      if (param !== null && params.some((other) => other.name === param.name)) {
        report(`The parameter ${param.name} is already declared above. Remove one of the lines.`)
      } else if (param !== null) {
        params.push(param)
      }
    } else if (tag === "chart") {
      const parsed = parseChart(content, report)
      if (parsed !== null && chart !== null) {
        report(repeated)
      } else if (parsed !== null) {
        chart = parsed
      }
    } else {
      report(`@${tag} is not known. Use @title, @description, @param or @chart.`)
    }
  }
  return { metadata: { title, description, params, chart }, problems }
}

/**
 * Returns the text of a snippet with another header. Only the lines whose meaning changes are
 * rewritten: the other comments and the SQL stay as they are. Throws when a value cannot be
 * written on a header line.
 */
export function patchSnippetHeader(text: string, next: SnippetMetadata): string {
  const { metadata: current } = parseSnippetHeader(text)
  const split = splitSnippet(text)
  const lineEnd = firstLineBreak(text, 0) || "\n"

  const title = oneLine(next.title)
  if (title !== current.title) {
    replaceLine(split, "title", title, lineEnd)
  }
  const description = oneLine(next.description)
  if (description !== current.description) {
    replaceLine(split, "description", description, lineEnd)
  }
  const params = next.params.map((param) => formatParam(param))
  if (params.join("\n") !== current.params.map((param) => formatParam(param)).join("\n")) {
    replaceParams(split, next.params, params, lineEnd)
  }
  const chart = next.chart === null ? null : formatChart(next.chart)
  if (chart !== (current.chart === null ? null : formatChart(current.chart))) {
    replaceLine(split, "chart", chart, lineEnd)
  }

  const header = split.lines.map((line) => line.text + line.lineEnd).join("")
  return split.byteOrderMark + header + split.body
}

function splitSnippet(text: string): SplitSnippet {
  const byteOrderMark = text.startsWith("\ufeff") ? "\ufeff" : ""
  const sql = text.slice(byteOrderMark.length)

  // Metadata is only read above the first statement, and never inside a block comment. A snippet has
  // no engine, so its header is read in the same way for all of them.
  const comments = new Set<number>()
  let lastComment = -1
  let at = 0
  while (at < sql.length) {
    if (" \t\n\r\f\v".includes(sql.charAt(at))) {
      at += 1
    } else if (sql.startsWith("--", at)) {
      comments.add(at)
      lastComment = at
      while (at < sql.length && !lineBreak.test(sql.charAt(at))) {
        at += 1
      }
    } else if (sql.startsWith("/*", at)) {
      const end = endOfBlockComment(sql, at, true)
      at = end === -1 ? sql.length : end
    } else {
      break
    }
  }

  const lines: HeaderLine[] = []
  let headerLines = 0
  let headerEnd = 0
  let start = 0
  while (start <= lastComment) {
    const lineEnd = firstLineBreak(sql, start)
    const end = lineEnd === "" ? sql.length : sql.indexOf(lineEnd, start)
    const line = sql.slice(start, end)
    const comment = line.trimStart()
    const isComment = comments.has(end - comment.length)
    const match = isComment ? metadataComment.exec(comment) : null
    const tag = match?.[1] ?? null
    const content = match === null ? "" : comment.slice(match[0].length).trim()
    lines.push({ text: line, lineEnd, tag, content })
    start = end + lineEnd.length
    if (tag !== null) {
      headerLines = lines.length
      headerEnd = start
    }
  }
  return { byteOrderMark, lines: lines.slice(0, headerLines), body: sql.slice(headerEnd) }
}

/** Returns the first line break at or after an offset, or nothing when there is none. */
function firstLineBreak(text: string, from: number): string {
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "\n") {
      return "\n"
    }
    if (text[at] === "\r") {
      return text[at + 1] === "\n" ? "\r\n" : "\r"
    }
  }
  return ""
}

/** Writes the only line of a tag, or removes it when the content is null. */
function replaceLine(
  split: SplitSnippet,
  tag: string,
  content: string | null,
  lineEnd: string,
): void {
  const first = split.lines.findIndex((line) => line.tag === tag)
  // A second line of the same tag would count once the first one is gone.
  split.lines = split.lines.filter(
    (line, index) => line.tag !== tag || (content !== null && index === first),
  )
  if (content === null) {
    return
  }
  const line = split.lines[first]
  if (line === undefined) {
    insertLine(split, tag, content, lineEnd)
  } else {
    rewrite(line, tag, content)
  }
}

/** Writes the parameters in order, on the lines of those that were already declared. */
function replaceParams(
  split: SplitSnippet,
  params: readonly SnippetParam[],
  contents: string[],
  lineEnd: string,
): void {
  const names = params.map((param) => param.name)
  const repeated = names.find((name, index) => names.indexOf(name) !== index)
  if (repeated !== undefined) {
    throw new Error(`The parameter ${repeated} is declared twice. Give each one its own name.`)
  }
  const seen = new Set<string>()
  const kept: HeaderLine[] = []
  split.lines = split.lines.filter((line) => {
    const param = line.tag === "param" ? parseParam(line.content, () => {}) : null
    if (param === null) {
      return true
    }
    if (seen.has(param.name) || !names.includes(param.name)) {
      return false
    }
    seen.add(param.name)
    kept.push(line)
    return true
  })
  for (const [index, content] of contents.entries()) {
    const line = kept[index]
    if (line === undefined) {
      insertLine(split, "param", content, lineEnd)
      continue
    }
    const current = parseParam(line.content, () => {})
    if (current === null || formatParam(current) !== content) {
      rewrite(line, "param", content)
    }
  }
}

/** Changes a line in place. Its indentation stays. */
function rewrite(line: HeaderLine, tag: string, content: string): void {
  const indentation = line.text.slice(0, line.text.length - line.text.trimStart().length)
  line.text = `${indentation}-- @${tag} ${content}`.trimEnd()
  line.content = content
}

/** Adds a line after those of the same tag or of the tags that come before it. */
function insertLine(split: SplitSnippet, tag: string, content: string, lineEnd: string): void {
  const rank = (line: HeaderLine) => (line.tag === null ? -1 : tags.indexOf(line.tag))
  const last = split.lines.findLastIndex(
    (line) => rank(line) !== -1 && rank(line) <= tags.indexOf(tag),
  )
  const next = split.lines.findIndex((line) => rank(line) > tags.indexOf(tag))
  const at = last === -1 ? Math.max(next, 0) : last + 1

  const added: HeaderLine = { text: "", lineEnd, tag, content }
  rewrite(added, tag, content)
  const previous = split.lines[at - 1]
  if (previous !== undefined && previous.lineEnd === "") {
    // The file ended there without a line break, and still does.
    previous.lineEnd = lineEnd
    added.lineEnd = ""
  }
  split.lines.splice(at, 0, added)
}

/** Puts a text on one line. A blank text is none. */
function oneLine(text: string | null): string | null {
  const line = (text ?? "").replace(/\s*[\r\n]\s*/g, " ").trim()
  return line === "" ? null : line
}

/** Reads `since date = 2026-01-01`. */
function parseParam(content: string, report: (message: string) => void): SnippetParam | null {
  const name = paramName.exec(content)?.[0]
  if (name === undefined) {
    report(
      "The @param line needs a name made of letters, digits and _, such as: -- @param since date = 2026-01-01",
    )
    return null
  }
  const rest = content.slice(name.length)
  const equals = rest.indexOf("=")
  const type = (equals === -1 ? rest : rest.slice(0, equals)).trim()
  return {
    name,
    type: type === "" ? null : type,
    defaultValue: equals === -1 ? null : rest.slice(equals + 1).trim(),
  }
}

/** Writes what follows `@param`. Throws when it could not be read back. */
export function formatParam(param: SnippetParam): string {
  const type = param.type?.trim() ?? ""
  const defaultValue = param.defaultValue?.trim() ?? null
  const content = [
    param.name,
    ...(type === "" ? [] : [type]),
    ...(defaultValue === null ? [] : [`= ${defaultValue}`.trim()]),
  ].join(" ")
  const read = lineBreak.test(content) ? null : parseParam(content, () => {})
  if (
    read === null ||
    read.name !== param.name ||
    (read.type ?? "") !== type ||
    read.defaultValue !== defaultValue
  ) {
    throw new Error(
      `The parameter ${param.name} cannot be saved. Its name holds letters, digits and _, its type has no equals sign, and everything fits on one line.`,
    )
  }
  return content
}

const chartExample = "such as: -- @chart bar x=month y=revenue"
const chartSetting = /^([^\s=]+)\s*=\s*/
const quotedColumn = /^"((?:[^"]|"")+)"/
const bareColumn = /^[^\s",=]+/

function unclear(rest: string): string {
  return `The @chart line is not clear at ${rest}. Write settings as name=column, ${chartExample}`
}

/**
 * Reads the names at the start of a text, with commas between them, and gives what follows them.
 * Null when a name is missing, or has characters that need quotes.
 */
function readColumns(text: string): { columns: string[]; rest: string } | null {
  const columns: string[] = []
  let rest = text
  while (true) {
    const quoted = quotedColumn.exec(rest)
    const found = quoted ?? bareColumn.exec(rest)
    if (found === null) {
      return null
    }
    columns.push(quoted === null ? found[0] : (quoted[1] ?? "").replaceAll('""', '"'))
    rest = rest.slice(found[0].length)
    const comma = /^\s*,\s*/.exec(rest)
    if (comma === null) {
      return { columns, rest }
    }
    rest = rest.slice(comma[0].length)
  }
}

/** Reads the names of columns as a `-- @chart` line has them, or gives null when they are not clear. */
export function parseColumns(text: string): readonly string[] | null {
  const written = text.trim()
  if (written === "") {
    return []
  }
  const names = readColumns(written)
  return names === null || names.rest !== "" ? null : names.columns
}

/** Reads `bar x=month y=revenue,"Total cost" series=region`. */
function parseChart(content: string, report: (message: string) => void): ChartSpec | null {
  const name = /^\S*/.exec(content)?.[0] ?? ""
  const type = chartTypes.find((known) => known === name)
  if (type === undefined) {
    const given = name === "" ? "The @chart line has no type" : `${name} is not a chart type`
    report(`${given}. Use one of ${chartTypes.join(", ")}, ${chartExample}`)
    return null
  }

  const settings = new Map<string, string[]>()
  let rest = content.slice(name.length).trimStart()
  while (rest !== "") {
    const match = chartSetting.exec(rest)
    if (match === null) {
      report(unclear(rest))
      return null
    }
    const setting = match[1] ?? ""
    if (setting !== "x" && setting !== "y" && setting !== "series" && setting !== "decimals") {
      report(`${setting} is not a chart setting. Use x, y, series and decimals, ${chartExample}`)
      return null
    }
    if (settings.has(setting)) {
      report(`The @chart line has ${setting} twice. Write several y columns as y=a,b.`)
      return null
    }
    rest = rest.slice(match[0].length)
    if (setting === "decimals") {
      const written = /^\S*/.exec(rest)?.[0] ?? ""
      if (!/^\d$/.test(written)) {
        report("The @chart line needs a whole number from 0 to 9 for decimals, such as decimals=2.")
        return null
      }
      settings.set(setting, [written])
      rest = rest.slice(written.length).trimStart()
      continue
    }
    const names = readColumns(rest)
    if (names === null) {
      report(
        `The @chart line needs a column name after ${setting}=. Put a name with spaces, commas or equals signs between double quotes.`,
      )
      return null
    }
    const { columns } = names
    rest = names.rest
    if (rest !== "" && rest.trimStart() === rest) {
      report(unclear(rest))
      return null
    }
    rest = rest.trimStart()
    if (setting !== "y" && columns.length > 1) {
      report(`The @chart line takes only one column for ${setting}.`)
      return null
    }
    settings.set(setting, columns)
  }

  const decimals = settings.get("decimals")?.[0]
  const chart: ChartSpec = {
    type,
    x: settings.get("x")?.[0] ?? null,
    y: settings.get("y") ?? [],
    series: settings.get("series")?.[0] ?? null,
    decimals: decimals === undefined ? null : Number(decimals),
  }
  const missing = missingSetting(chart)
  if (missing !== null) {
    report(`A ${type} chart needs ${missing}=<column>, ${chartExample}`)
    return null
  }
  return chart
}

/** Returns the first setting that a chart needs and does not have, or null. */
export function missingSetting({ type, x, y }: ChartSpec): "x" | "y" | null {
  return chartNeeds[type].find((setting) => (setting === "x" ? x === null : y.length === 0)) ?? null
}

/** Whether numbers can be written with that many decimals. */
export function isDecimals(count: number): boolean {
  return Number.isInteger(count) && count >= 0 && count <= 9
}

/** Writes what follows `@chart`. Throws when it could not be read back. */
export function formatChart(chart: ChartSpec): string {
  const missing = missingSetting(chart)
  if (missing !== null) {
    throw new Error(
      `The chart cannot be saved. A ${chart.type} chart needs a column for ${missing}.`,
    )
  }
  const parts: string[] = [chart.type]
  if (chart.x !== null) {
    parts.push(`x=${formatColumn(chart.x)}`)
  }
  if (chart.y.length > 0) {
    parts.push(`y=${chart.y.map((column) => formatColumn(column)).join(",")}`)
  }
  if (chart.series !== null) {
    parts.push(`series=${formatColumn(chart.series)}`)
  }
  if (chart.decimals !== null) {
    if (!isDecimals(chart.decimals)) {
      throw new Error("The chart cannot be saved. Its decimals must be a whole number from 0 to 9.")
    }
    parts.push(`decimals=${chart.decimals}`)
  }
  return parts.join(" ")
}

/** Writes a column name as `parseColumns` reads it. Throws when it could not be read back. */
export function formatColumn(name: string): string {
  if (name === "" || lineBreak.test(name)) {
    throw new Error(
      "The chart cannot be saved. A column needs a name on one line: add AS <name> to it in the query.",
    )
  }
  return bareColumn.exec(name)?.[0] === name ? name : `"${name.replaceAll('"', '""')}"`
}
