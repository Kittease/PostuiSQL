// `:export`: writes the rows of the statement on the screen in a file, or only those that are
// selected. The rows of a statement are read again from the server and written as they come, so any
// number of them fits in memory.
import { join, resolve } from "node:path"
import { type FileWriter, isCancelled, type Row, visible } from "../../core/index.ts"
import type { RowWriter } from "../../io/rows.ts"
import { notify } from "../actions.ts"
import { busy } from "../busy.ts"
import { formatNumber } from "../charts/numbers.ts"
import { confirm, type FormNote, form, inform } from "../components/dialog.ts"
import { fieldsAt, plural, type RowFormat, writerOf } from "../copy/writer.ts"
import type { Grid } from "../grid/grid.ts"
import { pathOf } from "../import/path.ts"
import type { App } from "../panel.ts"
import { sentence } from "../session.ts"
import type { AppState, OpenObject } from "../state.ts"

/** The formats that `:export` takes. */
export const exportFormats: readonly RowFormat[] = ["csv", "json", "sql"]

/** What is exported, and how. */
interface Export {
  readonly grid: Grid
  readonly format: RowFormat
  readonly writer: RowWriter
  /** The columns that are not hidden, by their place in a row. */
  readonly shown: readonly number[]
  readonly isSelection: boolean
  /** The name for the file when the user gives none. */
  readonly suggested: string
}

/** Where the rows go. */
interface Destination {
  /** As the user typed it, for the messages. */
  readonly typed: string
  readonly path: string
  /** Whether a file is there, which the user agreed to replace. */
  readonly replaces: boolean
}

/**
 * Exports the selected rows, or every row of the statement when none is selected, without the
 * hidden columns. Asks for the path when `typed` is empty, and before it replaces a file.
 */
export function startExport(app: App, format: RowFormat, typed: string): void {
  const { state } = app
  const { grid } = state
  if (state.report.opened !== null) {
    notify(state, "A report hides the rows. Close it to see them, then export them.", "warning")
    return
  }
  if (grid === null) {
    notify(state, "There are no rows to export. Run a statement first.")
    return
  }
  if (state.run.running) {
    notify(state, "A statement is still running. Wait for its rows, then export them.", "warning")
    return
  }
  if (grid.isCounting) {
    notify(state, "Wait until the rows are counted.", "warning")
    return
  }
  const shown = [...grid.shownColumns]
  const { connection } = state.session
  const isSelection = grid.selectedCount > 0
  // The user can go to another buffer while this one is prepared.
  const suggested = fileNameOf(state, format)
  app.run(async () => {
    try {
      const writer = await writerOf(app, format, fieldsAt(grid.fields, shown), connection)
      if (typeof writer === "string") {
        await inform(app, { title: "Not exported", message: writer, danger: true })
        return
      }
      const request: Export = { grid, format, writer, shown, isSelection, suggested }
      const destination = await askPath(app, request, typed.trim())
      if (destination !== null) {
        await exportTo(app, request, destination)
      }
    } catch (error) {
      if (isCancelled(error)) {
        notify(state, "The export was cancelled. No file was written.")
        return
      }
      const message = `${sentence(error)} No file was written.`
      await inform(app, { title: "Export failed", message, danger: true })
    }
  })
}

/**
 * Finds where to write: at `typed`, or where the user says when it is empty, is a folder, or is a
 * file to keep. Gives null when the user cancels.
 */
async function askPath(app: App, request: Export, typed: string): Promise<Destination | null> {
  const { files } = app.services
  const { grid, format, isSelection, suggested } = request
  let value = typed
  let note: FormNote | null = null
  for (;;) {
    if (value === "" || note !== null) {
      const what = isSelection ? plural(grid.selectedCount, "selected row") : "every row"
      const answer = await form(app, {
        title: `Export ${what} as ${format.toUpperCase()}`,
        message: `The file to write. A relative path starts from ${visible(resolve("."))}`,
        fields: [{ name: "path", label: "", value: value || suggested, required: true }],
        note,
      })
      if (answer === null) {
        return null
      }
      value = (answer.path ?? "").trim()
    }
    const path = pathOf(value)
    const kind = await files.kindOf(path)
    if (kind === null) {
      return { typed: value, path, replaces: false }
    }
    if (kind === "directory") {
      note = { level: "warning", text: `${visible(value)} is a folder. Add the name of a file.` }
      value = join(path, suggested)
    } else if (await mayReplace(app, `${visible(value)} already exists.`)) {
      return { typed: value, path, replaces: true }
    } else {
      note = { level: "info", text: `${visible(value)} is kept. Choose another name.` }
    }
  }
}

function mayReplace(app: App, reason: string): Promise<boolean> {
  return confirm(app, {
    title: "Replace the file?",
    message: `${reason} What it has now will be lost.`,
    yes: "Replace",
    no: "Keep",
    danger: true,
  })
}

function nameOf(open: OpenObject): string {
  return open.kind === "table" ? open.relation.name : open.kind === "query" ? open.title : open.name
}

/** Suggests a name for the file: that of the table, the query or the snippet that is open. */
function fileNameOf({ open }: AppState, format: RowFormat): string {
  const name = open === null ? "" : nameOf(open)
  // What a system refuses in the name of a file, and a dot or spaces at its ends.
  const safe = visible(name)
    .replace(/[/\\:*?"<>|]+/g, "-")
    .replace(/^[.\s]+|[.\s]+$/g, "")
  return `${safe === "" ? "result" : safe}.${format}`
}

/** Writes the file, and says so. Rejects without leaving anything when it cannot. */
async function exportTo(app: App, request: Export, destination: Destination): Promise<void> {
  const { state, services } = app
  const { grid, shown, isSelection } = request
  const { typed, path, replaces } = destination
  const name = visible(typed)
  const file = await services.files.openWriter(path)
  let count: number
  try {
    count = await writeRows(app, request, file, name)
    const isTaken = !replaces && (await services.files.kindOf(path)) !== null
    if (isTaken && !(await mayReplace(app, `${name} was created during the export.`))) {
      notify(state, `${name} is kept. The rows were not exported.`)
      return
    }
    await file.finish()
  } finally {
    // Nothing is left to drop once it is finished.
    await file.discard()
  }
  if (isSelection) {
    grid.clearSelection()
  }
  const hiddenCount = grid.columns.length - shown.length
  const without = hiddenCount === 0 ? "" : `, without ${plural(hiddenCount, "hidden column")}`
  const done = `Exported ${plural(count, "row")} to ${name}${without}.`
  if (!isSelection && grid.isTruncated) {
    notify(state, `${done} The statement returned more, which were not kept.`, "warning")
  } else {
    notify(state, done, "success")
  }
}

/** Writes the rows, and shows how far it is. Returns how many there were. */
async function writeRows(
  app: App,
  { grid, writer, shown, isSelection }: Export,
  file: FileWriter,
  name: string,
): Promise<number> {
  let count = 0
  await busy(app, { label: `Exporting to ${name}` }, async (signal, relabel) => {
    const take = async (rows: readonly Row[]) => {
      let text = ""
      for (const row of rows) {
        text += writer.row(shown.map((index) => row[index] ?? null))
      }
      await file.write(text)
      count += rows.length
      relabel(`Exporting ${progress(grid, count)} to ${name}`)
    }
    await file.write(writer.begin())
    if (isSelection) {
      const selected = await grid.selectedRows(signal)
      await take(selected.map(({ row }) => row))
    } else {
      await grid.readAll(take, signal)
    }
    await file.write(writer.end())
  })
  return count
}

/** How many rows are written, and out of how many when it is known: `1,200 of ~5,000 rows`. */
function progress({ rowCount, estimate }: Grid, count: number): string {
  const total = rowCount ?? estimate
  const isUseful = total !== null && total >= count
  const about = rowCount === null ? "~" : ""
  return isUseful
    ? `${formatNumber(count, 0)} of ${about}${plural(total, "row")}`
    : plural(count, "row")
}
