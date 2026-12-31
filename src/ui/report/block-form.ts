// The form of a block of a report: its fields, what is wrong in them, and the block they make.
import {
  chartTypes,
  formatColumn,
  missingSetting,
  parseColumns,
} from "../../config/snippet-header.ts"
import {
  type ChartSpec,
  type ChartType,
  type Dialect,
  type ReportBlock,
  type Snippet,
  visible,
} from "../../core/index.ts"
import { type FormField, type FormNote, type FormValues, form } from "../components/dialog.ts"
import { dialectOf } from "../engine.ts"
import type { App } from "../panel.ts"
import { problemOfSql } from "./query.ts"

/** What to ask with the form. */
export interface BlockFormOptions {
  readonly title: string
  /** What is in the fields. */
  readonly values: FormValues
  /** Whether the block runs a snippet, or SQL of its own. */
  readonly source: "snippet" | "sql"
  /** The names of the snippets that can be used, each once. */
  readonly snippets: readonly string[]
  /** The name of the field to start on. */
  readonly focus: string
  /** Why the form is there again, or null. */
  readonly note: FormNote | null
}

const chartNames: Record<ChartType, string> = {
  bar: "bar",
  "stacked-bar": "stacked bar",
  "hbar-stacked": "horizontal stacked bar",
  line: "line",
  area: "area",
  value: "value (one large number)",
  table: "table",
}

/** A name as the form takes it: in quotes when it has a space or a comma. */
function written(name: string): string {
  try {
    return formatColumn(name)
  } catch {
    // A name on two lines, which only a file can have. The form asks for another one.
    return name
  }
}

/** What a new block starts with: the chart of its snippet, or a table of all the columns. */
export function newBlock(snippet: Snippet | null): ReportBlock {
  const table: ChartSpec = { type: "table", x: null, y: [], series: null, decimals: null }
  return {
    title: snippet?.title ?? "",
    source: snippet === null ? { kind: "sql", sql: "" } : { kind: "snippet", name: snippet.name },
    chart: snippet?.chart ?? table,
    row: 1,
    width: 1,
  }
}

/** Fills the form with a block. */
export function valuesOfBlock({ title, source, chart }: ReportBlock): FormValues {
  const values: Record<string, string> = {}
  values.snippet = source.kind === "snippet" ? source.name : ""
  values.sql = source.kind === "sql" ? source.sql : ""
  values.title = title
  values.type = chart.type
  values.x = chart.x ?? ""
  values.y = chart.y.map((name) => written(name)).join(", ")
  values.series = chart.series ?? ""
  values.decimals = chart.decimals === null ? "" : String(chart.decimals)
  return values
}

/** The block that the fields make, in the place of `before`. Their values must be valid. */
export function blockOfValues(values: FormValues, before: ReportBlock): ReportBlock {
  const text = (name: string) => (values[name] ?? "").trim()
  const column = (name: string) => (text(name) === "" ? null : text(name))
  const { source } = before
  const sql = values.sql ?? ""
  return {
    title: text("title"),
    source:
      source.kind === "snippet"
        ? { kind: "snippet", name: values.snippet ?? source.name }
        : // The text that did not change stays as it is written, to the last space.
          { kind: "sql", sql: sql === source.sql ? sql : sql.trim() },
    chart: {
      type: chartTypes.find((type) => type === values.type) ?? "table",
      x: column("x"),
      y: parseColumns(values.y ?? "") ?? [],
      series: column("series"),
      decimals: text("decimals") === "" ? null : Number(text("decimals")),
    },
    row: before.row,
    width: before.width,
  }
}

/** What a chart cannot be drawn without: the field to fill in, and why. */
export interface MissingColumn {
  readonly field: string
  readonly message: string
}

/** Finds the column that the chart of a block needs and does not have, or null. */
export function missingColumn({ chart }: ReportBlock): MissingColumn | null {
  const field = missingSetting(chart)
  if (field === null) {
    return null
  }
  const what = field === "x" ? "a column for X" : "at least one column for Y"
  return { field, message: `This type of chart needs ${what}.` }
}

function fieldsOf({ values, source, snippets }: BlockFormOptions, dialect: Dialect): FormField[] {
  const own = values.snippet ?? ""
  // The snippet of the block can be missing. It stays until another one is chosen.
  const names = own === "" || snippets.includes(own) ? snippets : [own, ...snippets]
  const from: FormField =
    source === "sql"
      ? {
          name: "sql",
          label: "SQL",
          kind: "lines",
          value: values.sql ?? "",
          placeholder: "SELECT ...",
          required: true,
          validate: (sql) => problemOfSql(sql, dialect),
        }
      : {
          name: "snippet",
          label: "Snippet",
          kind: "choice",
          value: own,
          options: names.map((name) => ({ value: name, label: visible(name) })),
        }
  return [
    from,
    { name: "title", label: "Title", value: values.title ?? "", placeholder: "optional" },
    {
      name: "type",
      label: "Chart",
      kind: "choice",
      value: values.type ?? "",
      options: chartTypes.map((type) => ({ value: type, label: chartNames[type] })),
    },
    {
      name: "x",
      label: "X",
      value: values.x ?? "",
      placeholder: "column of the categories or dates",
    },
    {
      name: "y",
      label: "Y",
      value: values.y ?? "",
      placeholder: "columns of numbers, such as revenue, cost",
      validate: (text) =>
        parseColumns(text) === null ? 'Write a, b. A name with spaces is "a b".' : null,
    },
    {
      name: "series",
      label: "Series",
      value: values.series ?? "",
      placeholder: "optional: column that splits the numbers",
    },
    {
      name: "decimals",
      label: "Decimals",
      kind: "integer",
      value: values.decimals ?? "",
      placeholder: "optional: from 0 to 9",
      validate: (text) => (/^\d$/.test(text.trim()) ? null : "Use a number from 0 to 9."),
    },
  ]
}

/** Asks to fill in a block. Gives null when the user cancels. */
export function askBlock(app: App, options: BlockFormOptions): Promise<FormValues | null> {
  const { title, source, focus, note } = options
  return form(app, {
    title,
    message:
      source === "sql"
        ? "Tab leaves the SQL. Enter then saves the block."
        : "X, Y and Series are columns of the snippet.",
    fields: fieldsOf(options, dialectOf(app.state)),
    focus,
    note,
  })
}
