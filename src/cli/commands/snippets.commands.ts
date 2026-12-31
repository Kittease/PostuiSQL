import { pathOfItem } from "../../config/scoped-files.ts"
import { formatChart, formatParam } from "../../config/snippet-header.ts"
import { snippetFiles } from "../../config/snippets.ts"
import { type Snippet, snippetSql, visible, visibleLines } from "../../core/index.ts"
import { type Column, ownColumn, type Row } from "../../io/rows.ts"
import type { CommandContext } from "../context.ts"
import type { Command, OutputKey } from "../definition.ts"
import { withDefaults } from "../parameters.ts"
import { dialectOf, findProfile } from "../profile.ts"
import { flagWording, runQuery } from "../query.ts"
import { textColumns } from "../rows.ts"
import { defaultsOf, findItem, usableItems } from "../saved.ts"

const nameArgument = {
  name: "name",
  description: "The name of the snippet: its path below queries/, without .sql",
}

const output: readonly OutputKey[] = [
  { name: "name", description: "What the other commands call it, such as sales/revenue" },
  { name: "scope", description: "Where it is saved: repo (shared) or user" },
  { name: "path", description: "Its file" },
  { name: "title", description: "Its title, or null" },
  { name: "description", description: "What it is about, or null" },
  {
    name: "parameters",
    description:
      "The parameters it declares. List of: name, type, default; the last two can be null",
  },
  {
    name: "chart",
    description: "How to draw its rows, such as: bar x=month y=revenue; or null",
  },
]

/** In a table, parameters are text to read. */
function columnsOf({ format }: CommandContext): Column[] {
  return [
    ...textColumns("name", "scope", "path", "title", "description"),
    ...(format === "table" ? textColumns("parameters") : [ownColumn("parameters", "json")]),
    ...textColumns("chart"),
  ]
}

function rowOf(context: CommandContext, snippet: Snippet): Row {
  const { scope, name, title, description, params, chart } = snippet
  const parameters =
    context.format === "table"
      ? params.map(formatParam).join(", ")
      : JSON.stringify(
          params.map((param) => ({
            name: param.name,
            type: param.type,
            default: param.defaultValue,
          })),
        )
  return [
    name,
    scope,
    pathOf(context, snippet),
    title,
    description,
    parameters,
    chart === null ? null : formatChart(chart),
  ]
}

function pathOf({ services }: CommandContext, { scope, name }: Snippet): string {
  return pathOfItem(services.config.directories, snippetFiles, scope, name)
}

async function findSnippet(context: CommandContext): Promise<Snippet> {
  const name = context.input.required("name")
  return findItem(context, snippetFiles, await context.services.config.snippets.list(), name)
}

/** `postuisql snippets list`: the saved queries that the other commands take. */
const snippetsListCommand: Command = {
  name: "snippets list",
  summary: "List the saved queries",
  output,
  examples: [
    {
      command: "postuisql snippets list --format json",
      stdout:
        '[{"name":"sales/revenue","scope":"repo","path":"/home/ada/shop/.postuisql/queries/sales/revenue.sql","title":"Revenue by month","description":null,"parameters":[{"name":"since","type":"date","default":"2026-11-01"}],"chart":"bar x=month y=revenue"}]',
    },
  ],
  run: async (context) => {
    const snippets = await usableItems(context, await context.services.config.snippets.list())
    const rows = context.rows(columnsOf(context))
    for (const snippet of snippets) {
      await rows.row(rowOf(context, snippet))
    }
    await rows.end()
  },
}

/** `postuisql snippets show`: one saved query with its SQL. */
const snippetsShowCommand: Command = {
  name: "snippets show",
  summary: "Show a saved query and its SQL",
  arguments: [nameArgument],
  output: [...output, { name: "sql", description: "The whole file, comments included" }],
  examples: [
    {
      command: "postuisql snippets show sales/revenue | head -n 4",
      stdout: `sales/revenue (repo, /home/ada/shop/.postuisql/queries/sales/revenue.sql)

-- .postuisql/queries/sales/revenue.sql
-- @title Revenue by month`,
    },
  ],
  run: async (context) => {
    const snippet = await findSnippet(context)
    const sql = snippetSql(snippet)
    if (context.format === "table") {
      // The rest is in the comments at the top of the file.
      const heading = visible(`${snippet.name} (${snippet.scope}, ${pathOf(context, snippet)})`)
      await context.print(`${heading}\n\n${visibleLines(sql).trimEnd()}\n`)
      return
    }
    const rows = context.rows([...columnsOf(context), ...textColumns("sql")])
    await rows.row([...rowOf(context, snippet), sql])
    await rows.end()
  },
}

/** `postuisql snippets run`: prints the rows of a saved query. */
const snippetsRunCommand: Command = {
  name: "snippets run",
  summary: "Run a saved query and print its rows. It can only read",
  arguments: [nameArgument],
  flags: [
    {
      name: "profile",
      value: "name",
      required: true,
      description: "The saved profile to run it on",
    },
    {
      name: "param",
      value: "name=value",
      repeatable: true,
      description: "The value of the parameter :name, instead of its default",
    },
  ],
  examples: [
    {
      command:
        "postuisql snippets run sales/revenue --profile shop --param since=2026-12-01 --format json",
      stdout: '[{"month":"2026-12","orders":938,"revenue":681264.80}]',
      stderr: "1 row in 12 ms",
    },
  ],
  run: async (context) => {
    const { input } = context
    const snippet = await findSnippet(context)
    const profile = await findProfile(context, input.required("profile"))
    const sql = snippetSql(snippet)
    await runQuery(context, profile, {
      sql,
      params: withDefaults(sql, input.list("param"), defaultsOf(snippet), dialectOf(profile)),
      limit: undefined,
      write: false,
      wording: flagWording(
        `snippets run can only read. To let it write, run postuisql query <profile> --write --file "${pathOf(context, snippet)}".`,
      ),
    })
  },
}

/** The commands about saved queries. */
export const snippetsCommands: readonly Command[] = [
  snippetsListCommand,
  snippetsShowCommand,
  snippetsRunCommand,
]
