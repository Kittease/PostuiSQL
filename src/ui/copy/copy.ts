// Copies a value or rows of the grid to the clipboard of the system.
import { visible } from "../../core/index.ts"
import { writeAll } from "../../io/rows.ts"
import { notify } from "../actions.ts"
import { busy } from "../busy.ts"
import { inform } from "../components/dialog.ts"
import type { Grid } from "../grid/grid.ts"
import type { App } from "../panel.ts"
import type { AppState, Notification } from "../state.ts"
import { fieldsAt, plural, type RowFormat, writerOf } from "./writer.ts"

/** How rows can be written, by the name that `:copy` takes. */
export const copyFormats: readonly RowFormat[] = ["csv", "json", "sql", "tsv"]

/** How long after a press of the key a second one still belongs to it, in milliseconds. */
export const pressTime = 1000

const noRows = "There are no rows to copy."

/** Says what became of a copy, in place of what was said of the one before. */
function report(state: AppState, message: string, level: Notification["level"]): void {
  state.notifications = state.notifications.filter(({ id }) => id !== state.copy.message)
  notify(state, message, level)
  state.copy.message = state.notifications.find((one) => one.message === message)?.id ?? null
}

/**
 * Whether there is something to copy where the cursor is. While the rows are counted, it is not yet on
 * the row the user means, and the server knows nothing of a new row.
 */
function isReady({ state }: App, grid: Grid): boolean {
  if (grid.isCounting) {
    report(state, "Wait until the rows are counted.", "warning")
    return false
  }
  if (grid.newRow !== null && grid.selectedCount === 0) {
    report(state, "This row is new: it can be copied once it is applied.", "warning")
    return false
  }
  return true
}

/**
 * What the key does: copies the selected rows, or that many rows when there is a count, or else
 * the value under the cursor. A second press just after it copies the row, as `yy` does in vim.
 */
export function pressCopy(app: App, count: number, counted: boolean): void {
  const { state, services } = app
  const { grid, copy } = state
  if (grid === null || !isReady(app, grid)) {
    return
  }
  const { row, column } = grid
  const at = services.clock.now()
  const { press } = copy
  if (press !== null && press.row === row && press.column === column && at - press.at < pressTime) {
    copy.press = null
    if (press.single) {
      copyRows(app, "tsv", count)
    }
    return
  }
  const single = !counted && grid.selectedCount === 0
  copy.press = { row, column, at, single }
  if (single) {
    copyValue(app, grid)
  } else {
    copyRows(app, "tsv", count)
  }
}

/** Copies the value under the cursor, as the server sent it. */
function copyValue(app: App, grid: Grid): void {
  const { state } = app
  const { column } = grid
  const isLast = startCopy(state)
  app.run(async () => {
    const [found] = await busy(app, { label: "Reading the row" }, (signal) =>
      grid.rowsFromCursor(1, signal),
    )
    if (!isLast()) {
      return
    }
    if (found === undefined) {
      report(state, noRows, "info")
      return
    }
    const value = found.row[column] ?? null
    if (value === null) {
      report(state, "NULL has no text to copy.", "warning")
      return
    }
    const failure = await write(app, value)
    if (!isLast()) {
      return
    }
    if (failure === null) {
      report(state, "Copied the value.", "success")
    } else {
      report(
        state,
        `The value was not copied. The system clipboard failed: ${visible(failure)}`,
        "error",
      )
    }
  })
}

/**
 * Copies the selected rows, or `count` rows from the cursor when none is selected, without the
 * hidden columns. The rows are also kept whole in `state.copy`, even when the clipboard fails. The
 * selection is cleared once they are copied.
 */
export function copyRows(app: App, format: RowFormat, count = 1): void {
  const { state } = app
  const { grid, sources } = state
  if (grid === null) {
    report(state, `${noRows} Run a statement first.`, "info")
    return
  }
  if (!isReady(app, grid)) {
    return
  }
  const isLast = startCopy(state)
  const shown = [...grid.shownColumns]
  const { fields, hiddenCount } = grid
  // The app can leave it while the rows are read.
  const { connection } = state.session
  const { copy } = state
  let tell: (kept: boolean) => void = () => {}
  const reading = new Promise<boolean>((resolve) => {
    tell = resolve
  })
  copy.reading = reading
  // The first answer counts: what comes after the rows were kept changes nothing.
  const endReading = (kept: boolean) => {
    if (isLast()) {
      copy.reading = null
    }
    tell(kept)
  }
  const copyThem = async () => {
    // Before anything else waits: the cursor and the selection can change meanwhile.
    const isSelection = grid.selectedCount > 0
    const found = await busy(app, { label: "Reading the rows to copy" }, (signal) =>
      isSelection ? grid.selectedRows(signal) : grid.rowsFromCursor(count, signal),
    )
    if (!isLast()) {
      return
    }
    if (found.length === 0) {
      report(state, noRows, "info")
      return
    }
    const writer = await writerOf(app, format, fieldsAt(fields, shown), connection)
    if (!isLast()) {
      return
    }
    if (typeof writer === "string") {
      await inform(app, { title: "Not copied", message: writer, danger: true })
      return
    }
    const rows = found.map(({ row }) => row)
    copy.rows = { fields, rows, sources }
    endReading(true)
    const text = writeAll(
      writer,
      rows.map((row) => shown.map((index) => row[index] ?? null)),
    )
    const failure = await write(app, text)
    if (!isLast()) {
      return
    }
    if (failure !== null) {
      report(
        state,
        `Copied inside PostuiSQL only. The system clipboard failed: ${visible(failure)}`,
        "error",
      )
      return
    }
    if (isSelection) {
      grid.clearSelection()
    }
    const as = format === "tsv" ? "" : ` as ${format.toUpperCase()}`
    const without = hiddenCount === 0 ? "" : `, without ${plural(hiddenCount, "hidden column")}`
    report(state, `Copied ${plural(rows.length, "row")}${as}${without}.`, "success")
  }
  app.run(async () => {
    try {
      await copyThem()
    } finally {
      endReading(false)
    }
  })
}

/** Counts a new copy. The function returned tells whether no other one was started since. */
function startCopy({ copy }: AppState): () => boolean {
  copy.started++
  const { started } = copy
  return () => copy.started === started
}

/** Gives a text to the clipboard. Returns why it failed, or null. */
async function write({ services }: App, text: string): Promise<string | null> {
  try {
    await services.clipboard.write(text)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
