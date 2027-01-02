// Reads the plan of the statement under the cursor of the SQL panel, for the Explain tab.
import {
  type Connection,
  isCancelled,
  type ReadPlan,
  RefusedError,
  ServerError,
  type Value,
  visible,
} from "../../core/index.ts"
import { engineOf } from "../../engines/index.ts"
import {
  bindNamedParameters,
  messageBeforeBinding,
  positionBeforeBinding,
} from "../../sql/parameters.ts"
import { type Statement, splitStatements, statementAt } from "../../sql/statements.ts"
import { notify, showTab } from "../actions.ts"
import { contentOf, parkedContent } from "../buffers/buffers.ts"
import { busy } from "../busy.ts"
import { explainError } from "../capability.ts"
import type { FormValues } from "../components/dialog.ts"
import { createList, type ListItem, setItems } from "../components/list.ts"
import { Detail } from "../detail/detail.ts"
import { dialectOf } from "../engine.ts"
import { columnOf } from "../grid/columns.ts"
import type { App } from "../panel.ts"
import { bringPanels, showPanel } from "../panel-sizes/arrangement.ts"
import { askParameters } from "../run/parameters.ts"
import type { AppState } from "../state.ts"
import { measuringProblem } from "./measuring.ts"
import { describeNode, labelOf, type PlanRow, rowsOf, totalMs, writeMs } from "./plan-rows.ts"

/** The statement to explain, and where the text it was split from starts in the SQL panel. */
interface Target {
  readonly statement: Statement
  readonly from: number
}

/** The statement that is selected, or else the one under the cursor. Tells why there is none. */
function findTarget(state: AppState): Target | null {
  const { vim } = state.editor
  const { buffer } = vim
  const { selection } = buffer
  if (selection === undefined) {
    const statement = statementAt(buffer.text, buffer.offsetAt(buffer.cursor), dialectOf(state))
    if (statement !== undefined) {
      return { statement, from: 0 }
    }
    notify(state, "There is no statement to explain. Write one in the SQL panel.", "warning")
    return null
  }
  const statements = splitStatements(buffer.textIn(selection), dialectOf(state))
  const from = buffer.offsetAt(selection.start)
  vim.leaveVisual()
  if (state.focus === "sql") {
    state.mode = vim.mode
  }
  const statement = statements.at(0)
  if (statement === undefined || statements.length > 1) {
    const problem = statement === undefined ? "There is no statement" : "There are several"
    notify(state, `${problem} in the selection. Select the one to explain.`, "warning")
    return null
  }
  return { statement, from }
}

/**
 * Shows the plan of the statement of the SQL panel in the Explain tab, or tells why it cannot. With
 * `analyze`, the statement runs to be measured, and what it changed is undone.
 */
export function explainStatement(app: App, analyze: boolean): void {
  const { state } = app
  const { run, session } = state
  const { connection } = session
  if (state.report.opened !== null) {
    // Measuring runs the statement, which nobody sees.
    const message = "A report hides the SQL panel. Close it to see the statement, then explain it."
    notify(state, message, "warning")
    return
  }
  if (run.running) {
    const message = "A statement is still running. Cancel it first, or wait for it to end."
    notify(state, message, "warning")
    return
  }
  const target = findTarget(state)
  if (target === null) {
    return
  }
  if (connection === null) {
    notify(state, "Not connected. Press Enter on a profile, then explain it again.", "warning")
    return
  }
  const { text, writes } = target.statement
  const engine = engineOf(connection.target)
  const { dialect } = engine
  const unmeasured = analyze ? measuringProblem(engine, writes) : null
  if (unmeasured !== null) {
    notify(state, unmeasured, "warning")
    return
  }
  const { positional } = bindNamedParameters(text, dialect)
  if (positional > 0) {
    const message = `${dialect.placeholder(positional)} cannot be given a value. Write it as :name instead.`
    notify(state, message, "warning")
    return
  }
  if (analyze && writes && connection.target.readOnly) {
    const message =
      "This profile is read-only, and :explain analyze would run this write. :explain only plans it."
    notify(state, message, "warning")
    return
  }
  // The connection is then neither closed nor given another statement of the user.
  run.running = true
  // Nor is the buffer closed. It gets the plan, even when another one is on the screen by then.
  const id = state.buffers.active
  run.buffer = id
  app.run(async () => {
    try {
      const { statement, from } = target
      const whole = state.editor.vim.buffer.text
      const values = await askParameters(app, connection, whole, [statement], from)
      if (values !== null) {
        await explain(app, connection, target, values, analyze, id)
      }
    } finally {
      run.running = false
    }
  })
}

async function explain(
  app: App,
  connection: Connection,
  { statement, from }: Target,
  values: FormValues,
  analyze: boolean,
  id: number,
): Promise<void> {
  const { state } = app
  const { vim } = state.editor
  const before = vim.buffer.text
  const { text } = statement
  const engine = engineOf(connection.target)
  const { dialect } = engine
  const bound = bindNamedParameters(text, dialect)
  const { sql } = bound
  const params = bound.names.map((name): Value => values[name] ?? "")
  // The rows on the screen must not keep the connection busy.
  state.grid?.stopCounting()
  const label = analyze ? "Measuring the statement" : "Planning the statement"
  let read: ReadPlan | null
  try {
    read = await busy(app, { label }, async (signal) => {
      try {
        return await engine.readPlan(connection, sql, { analyze, params, signal })
      } catch (error) {
        // The server gives the same code to a statement that exceeds its time limit.
        if (signal.aborted && isCancelled(error)) {
          return null
        }
        throw error
      }
    })
  } catch (error) {
    if (error instanceof ServerError && error.position !== null) {
      // Unless the user went on with the text meanwhile.
      if (vim.mode === "normal" && vim.playing === undefined && vim.buffer.text === before) {
        // The server counts characters, from 1.
        const original = positionBeforeBinding(text, error.position, dialect)
        const offset = [...text].slice(0, original - 1).join("").length
        vim.moveTo(vim.buffer.positionAt(from + statement.start + offset))
      }
    }
    // On one line, without what would disturb the terminal.
    const reason = messageBeforeBinding(explainError(state, error), bound, dialect).replace(
      /\s*\n\s*/g,
      " ",
    )
    throw error instanceof RefusedError ? error : new Error(visible(reason))
  }
  if (read === null) {
    notify(state, "Cancelled.")
    return
  }
  const rows = showPlan(state, id, text, analyze, read)
  if (parkedContent(state, id) === null) {
    bringPanels(state, app.screen(), ["results"])
  }
  if (analyze) {
    const total = totalMs(rows)
    const time = total === null ? "Measured." : `Measured in ${writeMs(total)}.`
    notify(state, statement.writes ? `${time} What it changed was undone.` : time, "success")
  }
}

/**
 * Puts a plan in the Explain tab of a buffer, and gives its rows. The cursor stays on its node when
 * the statement is the same. The Results panel is shown for it, unless another buffer is.
 */
export function showPlan(
  state: AppState,
  id: number,
  sql: string,
  analyzed: boolean,
  { text, plans }: ReadPlan,
): readonly (PlanRow | null)[] {
  const { items, rows } = rowsOf(plans)
  const content = parkedContent(state, id)
  const explain = content === null ? state.explain : content.explain
  if (explain.shown?.sql !== sql) {
    explain.list = createList()
  }
  explain.shown = { sql, analyzed, text, rows }
  setItems(explain.list, items)
  if (content === null) {
    showTab(state, "explain")
    showPanel(state, "results")
  } else {
    content.tab = "explain"
  }
  return rows
}

/** Forgets the plan of every buffer: they are about the database of a connection that is gone. */
export function dropPlans(state: AppState): void {
  for (const buffer of state.buffers.list) {
    const { explain } = contentOf(state, buffer)
    explain.shown = null
    explain.list = createList()
  }
}

/** The row of the plan under the cursor, or null. */
export function currentRow({ explain }: AppState): PlanRow | null {
  const { shown, list } = explain
  return shown?.rows.at(list.visible.at(list.cursor) ?? 0) ?? null
}

/** Shows all that is known of a node over the panels. */
export function openNode({ state }: App, { id }: ListItem): void {
  const { shown, list } = state.explain
  const index = list.items.findIndex((item) => item.id === id)
  const row = index < 0 ? null : (shown?.rows.at(index) ?? null)
  if (row !== null) {
    const column = columnOf(labelOf(row.node), "text", { primary: false, foreign: false })
    state.detail = new Detail(column, describeNode(row))
  }
}

/** Copies the plan as the server sent it, which is what other tools read. */
export function copyPlan(app: App): void {
  const { state, services } = app
  const { shown } = state.explain
  if (shown === null) {
    notify(state, "There is no plan to copy. Type :explain first.", "warning")
    return
  }
  app.run(async () => {
    try {
      await services.clipboard.write(shown.text)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`The plan was not copied. The system clipboard failed: ${visible(reason)}`)
    }
    notify(state, "Copied the plan as JSON.", "success")
  })
}
