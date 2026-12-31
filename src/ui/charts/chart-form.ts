// The form of the chart. What it gives becomes the `-- @chart` line of the SQL text, and of the file
// when a snippet is open.
import { truncate } from "tui"
import {
  chartTypes,
  formatColumn,
  missingSetting,
  parseColumns,
  parseSnippetHeader,
  patchSnippetHeader,
} from "../../config/snippet-header.ts"
import {
  type ChartSpec,
  type ChartType,
  type Connection,
  endWithLineBreak,
  type Field,
  type ScopedRef,
  type Snippet,
  snippetText,
  visible,
} from "../../core/index.ts"
import { typesOf } from "../../engines/index.ts"
import { notify } from "../actions.ts"
import { type FormField, type FormValues, form, type Option } from "../components/dialog.ts"
import { type EditorState, setSaved } from "../editor/editor.ts"
import type { App } from "../panel.ts"
import type { AppState } from "../state.ts"
import { chartHeader, lastResult } from "./current.ts"
import { isNumeric } from "./numbers.ts"

/** The component of the Chart tab, for its keys. */
export const chartComponent = "chart"

/** A column that a chart can use. */
interface ChartColumn {
  readonly name: string
  readonly numeric: boolean
}

/** Asks for the type and the columns of the chart, then writes them where the statement is. */
export async function editChart(app: App): Promise<void> {
  const { state } = app
  const { editor, open, session } = state
  const { connection } = session
  const fields = lastResult(state)?.fields ?? []
  if (fields.length === 0 || connection === null) {
    const message = "Run a statement that returns rows first: a chart is made of their columns."
    notify(state, message, "warning")
    return
  }
  const current = chartHeader(state).chart
  const columns = columnsOf(state, connection, fields)
  const values = await form(app, {
    title: "Chart",
    message: describeColumns(columns),
    fields: fieldsOf(columns, current ?? firstChart(columns)),
  })
  if (values === null) {
    return
  }
  const chart = chartOf(columns, values, current?.decimals ?? null)
  writeInEditor(editor, chart)
  if (open?.kind !== "snippet") {
    notify(state, "The chart is a line of the SQL text. It is not saved in a file.")
    return
  }
  const { scope, name } = open
  await saveInFile(app, editor, { scope, name }, chart)
  notify(state, `Saved the chart in ${visible(name)}.sql.`, "success")
}

/** The columns of a result, once each: a chart takes the first one that has a name. */
function columnsOf(
  state: AppState,
  connection: Connection,
  fields: readonly Field[],
): readonly ChartColumn[] {
  const types = typesOf(connection)
  const { loaded } = state.chart
  const rows = loaded !== null && loaded.result === lastResult(state)?.id ? loaded.rows : []
  const columns: ChartColumn[] = []
  for (const [index, { name, typeOid }] of fields.entries()) {
    if (columns.some((column) => column.name === name)) {
      continue
    }
    // As when they are drawn, a column of text that only has numbers counts too.
    const values = rows.map((row) => row[index] ?? null).filter((value) => value !== null)
    const numeric =
      types.codec(typeOid).kind === "number" ||
      (values.length > 0 && values.every((value) => isNumeric(value)))
    columns.push({ name, numeric })
  }
  return columns
}

/** The columns that the names in the form are listed in. */
const listedWidth = 150

function describeColumns(columns: readonly ChartColumn[]): string {
  const names = columns.filter(({ numeric }) => numeric).map(({ name }) => written(name))
  return names.length === 0
    ? "No column of the result has numbers: only a table can show it."
    : truncate(`Columns with numbers: ${names.join(", ")}`, listedWidth)
}

/** A name as the form takes it. One that a header line cannot hold is refused when it is saved. */
function written(name: string): string {
  try {
    return visible(formatColumn(name))
  } catch {
    return visible(name)
  }
}

/** What the form starts with when there is no chart yet: the first numbers, by the first column. */
function firstChart(columns: readonly ChartColumn[]): ChartSpec {
  const x = columns.find(({ numeric }) => !numeric) ?? columns.at(0)
  const y = columns.find(({ name, numeric }) => numeric && name !== x?.name)
  return {
    type: "bar",
    x: x?.name ?? null,
    y: y === undefined ? [] : [y.name],
    series: null,
    decimals: null,
  }
}

/** The value of a choice that takes no column. The others are the index of a column. */
const none = "none"

function columnAt(columns: readonly ChartColumn[], value: string | undefined): string | null {
  return value === undefined || value === none ? null : (columns.at(Number(value))?.name ?? null)
}

function typeOf(values: FormValues): ChartType {
  return chartTypes.find((type) => type === values.type) ?? "bar"
}

function chartOf(
  columns: readonly ChartColumn[],
  values: FormValues,
  decimals: number | null,
): ChartSpec {
  return {
    type: typeOf(values),
    x: columnAt(columns, values.x),
    y: parseColumns(values.y ?? "") ?? [],
    series: columnAt(columns, values.series),
    decimals,
  }
}

function fieldsOf(columns: readonly ChartColumn[], chart: ChartSpec): readonly FormField[] {
  const choices: readonly Option[] = [
    { value: none, label: none },
    ...columns.map(({ name }, index): Option => ({ value: String(index), label: visible(name) })),
  ]
  const choiceOf = (name: string | null) => {
    const index = columns.findIndex((column) => column.name === name)
    return index < 0 ? none : String(index)
  }
  return [
    {
      name: "type",
      label: "Type",
      kind: "choice",
      options: chartTypes.map((type): Option => ({ value: type, label: type })),
      value: chart.type,
      // An empty field is not checked, so what is missing below is said here.
      validate: (_, values) =>
        (values.y ?? "").trim() === "" && needs(values, "y") ? "This type needs a y column." : null,
    },
    {
      name: "x",
      label: "x column",
      kind: "choice",
      options: choices,
      value: choiceOf(chart.x),
      validate: (value, values) =>
        value === none && needs(values, "x") ? "This type needs an x column." : null,
    },
    {
      name: "y",
      label: "y columns",
      value: chart.y.map((name) => written(name)).join(", "),
      placeholder: "such as revenue, orders",
      validate: (value, values) => numbersProblem(columns, value, typeOf(values)),
    },
    {
      name: "series",
      label: "Series column",
      kind: "choice",
      options: choices,
      value: choiceOf(chart.series),
    },
  ]
}

/** Whether a type cannot be drawn without a column for `setting`. */
function needs(values: FormValues, setting: "x" | "y"): boolean {
  const type = typeOf(values)
  const chart: ChartSpec =
    setting === "x"
      ? { type, x: null, y: [""], series: null, decimals: null }
      : { type, x: "", y: [], series: null, decimals: null }
  return missingSetting(chart) !== null
}

/** Says what is wrong with the `y` columns, or gives null. */
function numbersProblem(
  columns: readonly ChartColumn[],
  value: string,
  type: ChartType,
): string | null {
  const names = parseColumns(value)
  if (names === null) {
    return 'Write a, b. A name with spaces is "a b".'
  }
  for (const name of names) {
    const column = columns.find((one) => one.name === name)
    if (column === undefined) {
      return `There is no column ${visible(name)}.`
    }
    if (type !== "table" && !column.numeric) {
      return `${visible(name)} does not hold numbers.`
    }
  }
  return type === "value" && names.length > 2 ? "This type takes one or two y columns." : null
}

/** The text of a snippet with another chart. The other lines stay as they are. */
function withChart(text: string, chart: ChartSpec): string {
  const { title, description, params } = parseSnippetHeader(text).metadata
  return patchSnippetHeader(text, { title, description, params, chart })
}

/** Writes the chart in the SQL text, as one undo step. The cursor stays on its statement. */
function writeInEditor({ vim }: EditorState, chart: ChartSpec): void {
  const before = vim.buffer.lines
  const text = withChart(vim.buffer.text, chart)
  if (text === vim.buffer.text) {
    return
  }
  const { line, column } = vim.buffer.cursor
  vim.replaceText(text)
  const after = vim.buffer.lines
  const changed = after.findIndex((other, index) => other !== before[index])
  const moved = changed <= line ? after.length - before.length : 0
  vim.moveTo({ line: line + moved, column })
}

/**
 * Writes the chart in the file of a snippet, and nothing else: what is typed in the SQL panel and
 * not saved yet stays there.
 */
async function saveInFile(
  { services }: App,
  editor: EditorState,
  { scope, name }: ScopedRef,
  chart: ChartSpec,
): Promise<void> {
  const { snippets } = services.config
  const { value } = await snippets.list()
  const saved = value.find((snippet) => snippet.scope === scope && snippet.name === name)
  if (saved === undefined) {
    throw new Error(
      `The chart is only in the SQL panel: the file ${visible(name)}.sql is gone or cannot be read.`,
    )
  }
  const changed = withChart(saved.text, chart)
  const text = changed === saved.text ? changed : endWithLineBreak(changed)
  const { metadata } = parseSnippetHeader(text)
  const next: Snippet = {
    scope,
    name,
    text,
    title: metadata.title,
    description: metadata.description,
    params: metadata.params,
    chart: metadata.chart,
  }
  await snippets.save(next)
  setSaved(editor, snippetText(next))
}
