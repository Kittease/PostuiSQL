import { reportFiles } from "../../config/reports.ts"
import { pathOfItem } from "../../config/scoped-files.ts"
import { snippetFiles } from "../../config/snippets.ts"
import {
  type ChartSpec,
  findByName,
  type Loaded,
  type Report,
  type ReportBlock,
  type Snippet,
  snippetSql,
  visible,
} from "../../core/index.ts"
import type { Column, Row } from "../../io/rows.ts"
import type { CommandContext } from "../context.ts"
import type { Command, OutputKey } from "../definition.ts"
import type { ParameterDefault } from "../parameters.ts"
import { findProfile } from "../profile.ts"
import { type RunnableBlock, runReport } from "../report.ts"
import { integerOid, jsonOid, textColumns } from "../rows.ts"
import { defaultsOf, findItem, problemsOf, usableItems, warn } from "../saved.ts"
import { printSection } from "../sections.ts"

const nameArgument = {
  name: "name",
  description: "The name of the report: its file in reports/, without .toml",
}

const output: readonly OutputKey[] = [
  { name: "name", description: "What the other commands call it" },
  { name: "scope", description: "Where it is saved: repo (shared) or user" },
  { name: "path", description: "Its file" },
  { name: "title", description: "Its title, or its name when it has none" },
  {
    name: "refresh_seconds",
    description: "The time between two refreshes in the interface, or null",
  },
  {
    name: "parameters",
    description: "The values it gives to the parameters of its blocks. List of: name, value",
  },
  { name: "block_count", description: "How many blocks it has, without those with a mistake" },
]

/** In a table, parameters are text to read. */
function columnsOf({ format }: CommandContext): Column[] {
  return [
    ...textColumns("name", "scope", "path", "title"),
    { name: "refresh_seconds", typeOid: integerOid },
    ...(format === "table"
      ? textColumns("parameters")
      : [{ name: "parameters", typeOid: jsonOid }]),
    { name: "block_count", typeOid: integerOid },
  ]
}

function rowOf(context: CommandContext, report: Report): Row {
  const { name, scope, title, refreshSeconds, params, blocks } = report
  const parameters =
    context.format === "table"
      ? params.map((param) => `${param.name} = ${param.value}`).join(", ")
      : JSON.stringify(params.map((param) => ({ name: param.name, value: param.value })))
  return [
    name,
    scope,
    pathOf(context, report),
    title,
    refreshSeconds === null ? null : String(refreshSeconds),
    parameters,
    String(blocks.length),
  ]
}

function pathOf({ services }: CommandContext, { scope, name }: Report): string {
  return pathOfItem(services.config.directories, reportFiles, scope, name)
}

async function findReport(context: CommandContext): Promise<Report> {
  const name = context.input.required("name")
  return findItem(context, reportFiles, await context.services.config.reports.list(), name)
}

/** `postuisql reports list`: the dashboards that the other commands take. */
const reportsListCommand: Command = {
  name: "reports list",
  summary: "List the saved reports",
  output,
  examples: [
    {
      command: "postuisql reports list --format json",
      stdout:
        '[{"name":"sales-dashboard","scope":"repo","path":"/home/ada/shop/.postuisql/reports/sales-dashboard.toml","title":"Sales dashboard","refresh_seconds":null,"parameters":[{"name":"since","value":"2026-12-01"}],"block_count":2}]',
    },
  ],
  run: async (context) => {
    const reports = await usableItems(context, await context.services.config.reports.list())
    const rows = context.rows(columnsOf(context))
    for (const report of reports) {
      await rows.row(rowOf(context, report))
    }
    await rows.end()
  },
}

/** `postuisql reports show`: one report with its blocks. */
const reportsShowCommand: Command = {
  name: "reports show",
  summary: "Show a saved report and what its blocks run",
  arguments: [nameArgument],
  output: [
    ...output,
    {
      name: "blocks",
      description:
        "List of: title, snippet, sql, type, x, y, series, decimals, row, width. A block has either a snippet or sql, and the other is null",
    },
  ],
  examples: [
    {
      command: "postuisql reports show sales-dashboard --format json",
      stdout:
        '[{"name":"sales-dashboard","scope":"repo","path":"/home/ada/shop/.postuisql/reports/sales-dashboard.toml","title":"Sales dashboard","refresh_seconds":null,"parameters":[{"name":"since","value":"2026-12-01"}],"block_count":2,"blocks":[{"title":"Revenue by month","snippet":"sales/revenue","sql":null,"type":"bar","x":"month","y":["revenue"],"series":null,"decimals":null,"row":1,"width":1},{"title":"Pending orders","snippet":null,"sql":"SELECT count(*) AS orders FROM orders WHERE status = \'pending\'","type":"value","x":null,"y":["orders"],"series":null,"decimals":null,"row":1,"width":1}]}]',
    },
  ],
  run: async (context) => {
    const report = await findReport(context)
    if (context.format === "table") {
      await printSections(context, report)
      return
    }
    const rows = context.rows([...columnsOf(context), { name: "blocks", typeOid: jsonOid }])
    await rows.row([...rowOf(context, report), `[${report.blocks.map(blockJson).join(",")}]`])
    await rows.end()
  },
}

function blockJson({ title, source, chart, row, width }: ReportBlock): string {
  return JSON.stringify({
    title: title === "" ? null : title,
    snippet: source.kind === "snippet" ? source.name : null,
    sql: source.kind === "sql" ? source.sql : null,
    type: chart.type,
    x: chart.x,
    y: chart.y,
    series: chart.series,
    decimals: chart.decimals,
    row,
    width,
  })
}

/** Prints a heading, then a small table for the parameters and one for the blocks. */
async function printSections(context: CommandContext, report: Report): Promise<void> {
  const { name, scope, title, refreshSeconds, params, blocks } = report
  const refresh = refreshSeconds === null ? "" : `, refreshed every ${refreshSeconds} s`
  const heading = `${name} (${scope}, ${pathOf(context, report)})\n${title}${refresh}`
  await context.print(`${heading.split("\n").map(visible).join("\n")}\n`)
  await printSection(
    context,
    "Parameters",
    ["name", "value"],
    params.map((param): Row => [param.name, param.value]),
  )
  await printSection(
    context,
    "Blocks",
    ["block", "title", "type", "columns", "row", "width", "runs"],
    blocks.map(
      (block, index): Row => [
        String(index + 1),
        block.title,
        block.chart.type,
        describeColumns(block.chart),
        String(block.row),
        String(block.width),
        block.source.kind === "snippet" ? `snippet ${block.source.name}` : block.source.sql.trim(),
      ],
    ),
  )
}

/** The columns that a chart uses, written as in a `-- @chart` line. */
function describeColumns({ x, y, series }: ChartSpec): string {
  return [
    ...(x === null ? [] : [`x=${x}`]),
    ...(y.length === 0 ? [] : [`y=${y.join(",")}`]),
    ...(series === null ? [] : [`series=${series}`]),
  ].join(" ")
}

/** `postuisql reports run`: the rows behind a dashboard. */
const reportsRunCommand: Command = {
  name: "reports run",
  summary: "Run every block of a saved report and print their rows. It can only read",
  arguments: [nameArgument],
  flags: [
    {
      name: "profile",
      value: "name",
      required: true,
      description: "The saved profile to run it on",
    },
  ],
  output: [
    { name: "block", description: "Its number, from 1. Blocks with a mistake are not counted" },
    { name: "title", description: "The title of the block, or null" },
    { name: "snippet", description: "The snippet it runs, or null. Not in CSV" },
    { name: "type", description: "How the interface draws it. Not in CSV" },
    { name: "rows", description: "What it returned: one object per row, as for query. Not in CSV" },
    { name: "error", description: "Why the block failed, or null. Not in CSV: see stderr" },
    { name: "row", description: "Only in CSV, which has a line per value: the row, from 1" },
    { name: "column", description: "Only in CSV: the column of the value" },
    { name: "value", description: "Only in CSV: the value" },
  ],
  examples: [
    {
      command: "postuisql reports run sales-dashboard --profile shop --format json",
      stdout: `[{"block":1,"title":"Revenue by month","snippet":"sales/revenue","type":"bar","rows":[{"month":"2026-12","orders":938,"revenue":681264.80}]
,"error":null},
{"block":2,"title":"Pending orders","snippet":null,"type":"value","rows":[{"orders":2500}]
,"error":null}]`,
      stderr: `Block 1 (Revenue by month): 1 row in 12 ms
Block 2 (Pending orders): 1 row in 12 ms`,
    },
  ],
  run: async (context) => {
    const report = await findReport(context)
    const profile = await findProfile(context, context.input.required("profile"))
    const snippets = await context.services.config.snippets.list()
    const values = report.params.map(
      (param): ParameterDefault => ({ name: param.name, value: param.value }),
    )
    await warnOfSnippets(context, report, snippets)
    await runReport(
      context,
      profile,
      report.blocks.map((block) => runnable(block, snippets.value, values)),
    )
  },
}

/** Tells what is wrong in the snippets of a report, and nothing about the others. */
async function warnOfSnippets(
  context: CommandContext,
  { blocks }: Report,
  { problems }: Loaded<readonly Snippet[]>,
): Promise<void> {
  const names = new Set(
    blocks.flatMap(({ source }) => (source.kind === "snippet" ? [source.name] : [])),
  )
  for (const name of names) {
    await warn(context, problemsOf(context, snippetFiles, problems, name))
  }
}

/** The values of the report come before the defaults of the snippet. */
function runnable(
  block: ReportBlock,
  snippets: readonly Snippet[],
  values: readonly ParameterDefault[],
): RunnableBlock {
  const { source } = block
  if (source.kind === "sql") {
    return { block, sql: source.sql, defaults: values }
  }
  const snippet = findByName(snippets, source.name)
  if (snippet === null) {
    return { block, sql: null, defaults: values }
  }
  return { block, sql: snippetSql(snippet), defaults: [...values, ...defaultsOf(snippet)] }
}

/** The commands about reports. */
export const reportsCommands: readonly Command[] = [
  reportsListCommand,
  reportsShowCommand,
  reportsRunCommand,
]
