// The filter builder: the conditions of the statement of the rows, in a list over the panels. They
// are added, changed and removed there without writing SQL, then applied together.
import {
  type Dialect,
  type Engine,
  RefusedError,
  type TypeRegistry,
  visible,
} from "../../core/index.ts"
import { engineOf, typesOf } from "../../engines/index.ts"
import {
  type ColumnCondition,
  type Condition,
  conditionText,
  conditionTexts,
  notFilterable,
  readFilters,
} from "../../sql/rewrite.ts"
import { notify } from "../actions.ts"
import { type FormField, form, type Option, prompt, select } from "../components/dialog.ts"
import {
  createList,
  currentItem,
  goToId,
  type ListItem,
  type ListState,
  setItems,
} from "../components/list.ts"
import type { App } from "../panel.ts"
import { readyConnection } from "../run/run.ts"
import {
  buildCondition,
  type DraftCondition,
  type FilterColumn,
  filterColumns,
  needsText,
  takesValue,
  unknownColumn,
  valueProblem,
  valueText,
  withConditions,
} from "./conditions.ts"
import { requireStatement, rewrite } from "./filter.ts"

/** The component that has the keys while the builder is open. */
export const builderComponent = "filter-builder"

/** A condition of the list. */
interface Entry extends DraftCondition {
  readonly id: string
  /** Its SQL, as the statement has it until it is edited. */
  readonly text: string
}

/** The list of the conditions, open over the panels. */
export interface FilterBuilder {
  /** The engine that the statement runs on. */
  readonly engine: Engine
  /** The types of its database. */
  readonly types: TypeRegistry
  /** The columns of the rows, without those that share a name. */
  readonly columns: readonly FilterColumn[]
  /** How many conditions the statement has. */
  readonly count: number
  /** In the order of the statement, the new ones last. */
  entries: readonly Entry[]
  /** The same, as they are drawn. */
  readonly list: ListState
  /** How many entries were made, for their ids. */
  made: number
  /**
   * Whether a question about a condition is open, or its answer not in the list yet: a key read
   * together with the one that answers must not apply the list without it.
   */
  asking: boolean
}

/** Shows the entries, with the cursor on one of them. */
function show(builder: FilterBuilder, entries: readonly Entry[], id: string | null): void {
  builder.entries = entries
  const items = entries.map(
    (entry): ListItem => ({
      id: entry.id,
      label: visible(entry.text.replace(/\s+/g, " ")),
      kind: "item",
      depth: 0,
    }),
  )
  setItems(builder.list, items)
  if (id !== null) {
    goToId(builder.list, id)
  }
}

/** Opens the builder on the conditions of the statement of the rows. */
export function openBuilder(app: App): void {
  const { state } = app
  const connection = state.grid === null ? null : readyConnection(state)
  if (state.grid === null || connection === null) {
    return
  }
  const statement = requireStatement(state)
  if (statement === null) {
    return
  }
  const engine = engineOf(connection.target)
  const filters = readFilters(statement.text, engine.dialect)
  if (filters === null) {
    notify(state, notFilterable, "warning")
    return
  }
  const { conditions } = filters
  const types = typesOf(connection)
  const builder: FilterBuilder = {
    engine,
    types,
    columns: filterColumns(state.grid.fields, types),
    count: conditions.length,
    entries: [],
    list: createList(),
    made: conditions.length,
    asking: false,
  }
  const texts = conditionTexts(statement.text, engine.dialect)
  const entries = conditions.map(
    (condition, index): Entry => ({
      condition,
      origin: index,
      edited: false,
      id: String(index),
      text: texts[index] ?? conditionText(condition, engine.dialect),
    }),
  )
  show(builder, entries, null)
  state.filterBuilder = builder
}

/** The entry under the cursor, or null in an empty list. */
function currentEntry({ entries, list }: FilterBuilder): Entry | null {
  const id = currentItem(list)?.id
  return entries.find((entry) => entry.id === id) ?? null
}

/** Asks for one of the columns of the rows, starting on one of them. */
async function askColumn(
  app: App,
  { columns }: FilterBuilder,
  start: string | null,
): Promise<FilterColumn | null> {
  if (columns.length === 0) {
    notify(
      app.state,
      "No column of the rows has a name of its own. Name them with AS, then run the statement again.",
      "warning",
    )
    return null
  }
  const options = columns.map(
    ({ name, codec }): Option => ({
      value: name,
      label: `${visible(name)}  ${visible(codec.typeName)}`,
    }),
  )
  const name = await select(
    app,
    start === null
      ? { title: "Column to filter", options }
      : { title: "Column to filter", options, value: start },
  )
  return columns.find((column) => column.name === name) ?? null
}

const booleans: readonly Option[] = [
  { value: "true", label: "true" },
  { value: "false", label: "false" },
]

/** What the form says about the values that a column takes. */
function describeValues({ codec, labels, operators }: FilterColumn, engine: Engine): string {
  if (labels.length > 0) {
    const listed = labels.slice(0, 10).map((label) => visible(label))
    return `One of: ${listed.join(", ")}${labels.length > 10 ? ", …" : ""}`
  }
  return operators.includes("=")
    ? `Type: ${visible(codec.typeName)}`
    : `${engine.name} cannot compare the type ${visible(codec.typeName)}. Write other conditions with :where.`
}

/**
 * Asks for the operator and the value of a condition on a column. Gives null when the user cancels,
 * and when nothing changed.
 *
 * @param start the condition to start from. Its operator is kept when the column has it.
 */
async function askCondition(
  app: App,
  { engine }: FilterBuilder,
  column: FilterColumn,
  start: ColumnCondition | null,
): Promise<ColumnCondition | null> {
  const { operators, codec } = column
  const value = start === null ? "" : valueText(column, start)
  const kept = operators.find((operator) => operator === start?.operator)
  const fields: FormField[] = [
    {
      name: "operator",
      label: "Operator",
      kind: "choice",
      options: operators.map((operator): Option => ({ value: operator, label: operator })),
      value: kept ?? operators.at(0) ?? "",
    },
  ]
  if (codec.kind === "boolean") {
    fields.push({ name: "value", label: "Value", kind: "choice", options: booleans, value })
  } else if (operators.includes("=")) {
    fields.push({
      name: "value",
      label: "Value",
      value,
      placeholder: "IN takes several: a, b",
      requiredWhen: (values) => needsText(column, values.operator ?? ""),
      validate: (text, values) => valueProblem(column, values.operator ?? "", text),
    })
  }
  const values = await form(app, {
    title: `Filter by ${visible(column.name)}`,
    message: describeValues(column, engine),
    fields,
    focus: kept !== undefined && value !== "" ? "value" : "operator",
  })
  const operator = operators.find((one) => one === values?.operator)
  const text = values?.value ?? ""
  if (values === null || operator === undefined) {
    return null
  }
  const isSame =
    column.name === start?.column && operator === kept && (text === value || !takesValue(operator))
  return isSame ? null : buildCondition(column, operator, text)
}

/** Runs what asks about a condition. The builder takes no other key until it has the answer. */
export function askInBuilder(
  app: App,
  builder: FilterBuilder,
  ask: (app: App, builder: FilterBuilder) => Promise<void>,
): void {
  builder.asking = true
  app.run(async () => {
    try {
      await ask(app, builder)
    } finally {
      builder.asking = false
    }
  })
}

/** Asks for a condition on a column of the rows, and puts it at the end of the list. */
export async function addToBuilder(app: App, builder: FilterBuilder): Promise<void> {
  const { grid } = app.state
  const column = await askColumn(app, builder, grid?.fields[grid.column]?.name ?? null)
  const condition = column === null ? null : await askCondition(app, builder, column, null)
  if (condition === null) {
    return
  }
  const id = String(builder.made)
  builder.made++
  const text = conditionText(condition, builder.engine.dialect)
  show(builder, [...builder.entries, { condition, origin: null, edited: true, id, text }], id)
}

/** Puts another condition in place of one of the list. */
function change(builder: FilterBuilder, { origin, id }: Entry, condition: Condition): void {
  const text = conditionText(condition, builder.engine.dialect)
  const entries = builder.entries.map(
    (entry): Entry => (entry.id === id ? { condition, origin, edited: true, id, text } : entry),
  )
  show(builder, entries, id)
}

/** The column of a condition, when the form can show the whole of the condition. */
function columnOf({ columns, types }: FilterBuilder, condition: Condition): FilterColumn | null {
  if (condition.kind === "raw") {
    return null
  }
  const name = condition.column
  const column = columns.find((one) => one.name === name) ?? unknownColumn(name, types)
  return column.operators.includes(condition.operator) ? column : null
}

function sqlProblem(sql: string, dialect: Dialect): string | null {
  try {
    conditionText({ kind: "raw", sql }, dialect)
    return null
  } catch (error) {
    if (error instanceof RefusedError) {
      return error.message
    }
    throw error
  }
}

/**
 * Asks for another operator and another value for the condition under the cursor. One that the form
 * cannot show is changed as SQL.
 */
export async function editInBuilder(app: App, builder: FilterBuilder): Promise<void> {
  const entry = currentEntry(builder)
  if (entry === null) {
    return
  }
  const { condition } = entry
  const column = columnOf(builder, condition)
  if (condition.kind === "column" && column !== null) {
    const next = await askCondition(app, builder, column, condition)
    if (next !== null) {
      change(builder, entry, next)
    }
    return
  }
  const sql = await prompt(app, {
    title: "Condition in SQL",
    value: entry.text,
    validate: (text) => sqlProblem(text, builder.engine.dialect),
  })
  if (sql !== null && sql !== entry.text) {
    change(builder, entry, { kind: "raw", sql })
  }
}

/** Asks for another column for the condition under the cursor, then for what goes with it. */
export async function changeColumnInBuilder(app: App, builder: FilterBuilder): Promise<void> {
  const entry = currentEntry(builder)
  if (entry === null) {
    return
  }
  const { condition } = entry
  if (condition.kind === "raw") {
    notify(app.state, "This condition is written in SQL. Edit it to change its column.")
    return
  }
  const column = await askColumn(app, builder, condition.column)
  const next = column === null ? null : await askCondition(app, builder, column, condition)
  if (next !== null) {
    change(builder, entry, next)
  }
}

/** Takes conditions out of the list, from the one under the cursor on. */
export function removeFromBuilder(builder: FilterBuilder, count: number): void {
  const { entries, list } = builder
  const from = Math.max(0, list.cursor)
  show(
    builder,
    entries.filter((_, index) => index < from || index >= from + count),
    null,
  )
}

/** Closes the builder, and runs the statement of the rows with the conditions of the list. */
export function applyBuilder(app: App, builder: FilterBuilder): void {
  const { state } = app
  const statement = readyConnection(state) === null ? null : requireStatement(state)
  if (statement === null) {
    return
  }
  state.filterBuilder = null
  const { count, entries, engine } = builder
  rewrite(app, statement, (sql) => withConditions(sql, count, entries, engine.dialect), {
    ofRows: true,
    unchanged: "The conditions did not change.",
  })
}
