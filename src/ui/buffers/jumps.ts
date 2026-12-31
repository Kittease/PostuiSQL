// Going back and forward through what was on the screen, and the rows that take the place of others in
// the buffer of a table. These are read again when a jump leads back to them.
import { notify } from "../actions.ts"
import { dialectOf } from "../engine.ts"
import { sqlOfRows } from "../filter/filter.ts"
import { wasTyped } from "../filter/typed.ts"
import type { App } from "../panel.ts"
import { closeReport } from "../report/report.state.ts"
import { readyConnection, runChosen } from "../run/run.ts"
import type { AppState } from "../state.ts"
import type { EarlierRows } from "./buffers.state.ts"
import { contentOf, jump, jumpTarget, keepRowsOfJumps, nameOf } from "./buffers.ts"

/**
 * Puts another statement of its table in the active buffer, as one undo step, and reads its rows. The
 * jumps that lead to the buffer remember those it had. Nothing must have been typed there.
 */
export function replaceRows(app: App, { text, values, row, column }: EarlierRows): void {
  const { state } = app
  keepRowsOfJumps(state)
  const shown = sqlOfRows(state)
  const { vim } = state.editor
  vim.settle()
  vim.replaceText(text)
  const sql = text.trim().replace(/;$/, "")
  state.filter.written = shown === null ? null : { sql, rows: shown }
  runChosen(app, values, { row, column })
}

/** What the buffer of a jump has now. */
function targetOf(state: AppState, id: number) {
  const buffer = state.buffers.list.find((one) => one.id === id)
  return buffer === undefined ? null : contentOf(state, buffer)
}

/**
 * Goes back to what was shown before, or forward again when `steps` is positive. When other rows have
 * taken the place of those of the jump, they are read again, with the cursor on its cell. Returns
 * false when there is nothing that way.
 */
export function walkJumps(app: App, steps: number): boolean {
  const { state } = app
  const target = jumpTarget(state, steps)
  const content = target === null ? null : targetOf(state, target.buffer)
  if (target === null || content === null) {
    return false
  }
  const { rows } = target
  if (rows === null) {
    return jump(state, steps)
  }
  // It hides the buffers, and nothing runs behind it.
  closeReport(state)
  if (wasTyped(content.editor, content.filter, dialectOf(state))) {
    jump(state, steps)
    notify(
      state,
      `The earlier rows of ${nameOf(content.open)} are not shown again, to keep the SQL that you typed.`,
      "warning",
    )
    return true
  }
  if (content.editor.vim.buffer.text === rows.text && content.grid !== null) {
    jump(state, steps)
    content.grid.goToRow(rows.row)
    content.grid.goToColumn(rows.column)
    return true
  }
  if (readyConnection(state) !== null) {
    jump(state, steps)
    replaceRows(app, rows)
  }
  return true
}
