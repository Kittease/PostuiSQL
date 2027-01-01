// `:import`: reads a CSV file, shows what the table would receive, then writes it in one
// transaction. It does not go through the change queue.
import { basename } from "node:path"
import {
  type CatalogSnapshot,
  type Column,
  type Connection,
  type Engine,
  type ImportFailure,
  type ImportProgress,
  isCancelled,
  RefusedError,
  type Relation,
  type RelationRef,
  type Row,
} from "../../core/index.ts"
import { cellChecks, findUnevenRow, matchHeader } from "../../db/import-check.ts"
import { engineOf, typesOf } from "../../engines/index.ts"
import { CsvParser } from "../../io/csv.ts"
import { notify } from "../actions.ts"
import { busy } from "../busy.ts"
import { formatNumber } from "../charts/numbers.ts"
import { confirm, inform } from "../components/dialog.ts"
import type { App } from "../panel.ts"
import { pathOf } from "./path.ts"
import { type CellProblem, previewBody, previewedRows, problemsIn } from "./preview.ts"

/**
 * Imports the file named by `typed` into a table, after the user has seen its first rows. What
 * goes wrong is explained in a dialog: the sentences are longer than the status line.
 */
export async function importCsv(
  app: App,
  connection: Connection,
  relation: RelationRef,
  typed: string,
): Promise<void> {
  try {
    await runImport(app, connection, relation, typed)
  } catch (error) {
    if (isCancelled(error)) {
      notify(app.state, "The import was cancelled. Nothing was written.")
      return
    }
    const message = error instanceof Error ? error.message : String(error)
    await inform(app, { title: "Import failed", message, danger: true })
  }
}

async function runImport(
  app: App,
  connection: Connection,
  ref: RelationRef,
  typed: string,
): Promise<void> {
  const { services, state } = app
  if (connection.target.readOnly) {
    throw new RefusedError(
      "This profile is read-only, so nothing can be imported. Connect with a profile that can write.",
    )
  }
  const path = pathOf(typed)
  const file = basename(path)
  const [header, rows] = await busy(app, { label: `Reading ${file}`, cancellable: false }, () =>
    readCsv(app, path),
  )
  // Read again: the checks must not refuse a column or a label that was added since.
  const catalog = await busy(app, { label: "Reading the table", cancellable: false }, () =>
    services.catalog.refresh(connection),
  )
  const engine = engineOf(connection.target)
  const relation = tableIn(catalog, ref, engine)
  const table = `${relation.schema}.${relation.name}`
  const { matched, unknown, computed, missing } = matchHeader(header, relation)
  const uneven = findUnevenRow(header, rows)
  if (uneven >= 0) {
    throw new RefusedError(
      `Row ${count(uneven + 1)} of ${file} has ${plural(rows[uneven]?.length ?? 0, "value")} and the header has ${count(header.length)}. Check its commas and its quotes. Nothing was imported.`,
    )
  }
  if (unknown.length > 0 && !(await confirmSkipped(app, file, table, unknown))) {
    return
  }

  const columns = matched.map(({ column }) => column)
  const values = rows.map((row): Row => matched.map(({ position }) => row[position] ?? null))
  const checks = cellChecks(columns, connection.types, engine, catalog.enums)
  const problems = problemsIn(values, columns, checks)
  const title = `Import into ${table}`
  const body = previewBody(values, columns, problems, typesOf(connection), state.theme)
  const [problem] = problems
  if (problem !== undefined) {
    const message = `${problemSentence(problem, problems.length)} Correct ${file}, then import it again. Nothing was written.`
    await inform(app, { title, message, body, danger: true })
    return
  }
  const message = [
    `${plural(rows.length, "row")} of ${file} will be added to ${table}. Nothing is written yet.`,
    ...(rows.length > previewedRows ? ["These are the first ones."] : []),
    ...withoutRollback(relation),
    ...otherColumns(relation, columns, [...unknown, ...computed], missing),
  ].join(" ")
  if (!(await confirm(app, { title, message, body, yes: "Import" }))) {
    return
  }

  const total = rows.length
  const result = await busy(app, { label: progressLabel(0, total) }, (signal, relabel) =>
    services.data.importRows(
      connection,
      { relation, columns, rows: values },
      {
        signal,
        onProgress: ({ phase, rows: done }: ImportProgress) =>
          relabel(
            phase === "writing" ? progressLabel(done, total) : "Looking for the row at fault",
          ),
      },
    ),
  )
  if (!result.ok) {
    await inform(app, { title: "Import failed", message: failureSentence(result), danger: true })
    return
  }
  const left = total - result.count
  if (left > 0) {
    notify(
      state,
      `${plural(result.count, "row")} imported into ${table}. The table left out ${count(left)}.`,
      "warning",
    )
  } else {
    notify(state, `${plural(result.count, "row")} imported into ${table}.`, "success")
  }
}

/** Reads the header and the rows of a file. */
async function readCsv({ services }: App, path: string): Promise<readonly [Row, readonly Row[]]> {
  const text = await services.files.readText(path)
  if (text === null) {
    throw new RefusedError(`There is no file ${path}. Check the path, then try again.`)
  }
  const parser = new CsvParser()
  const lines = [...parser.push(text), ...parser.end()]
  const header = lines.at(0)
  if (header === undefined || lines.length === 1) {
    throw new RefusedError(
      `${path} has no rows to import. It needs a line with the names of the columns, then the rows.`,
    )
  }
  return [header, lines.slice(1)]
}

/** Finds the table to write to, and refuses what is not one. */
function tableIn(
  { relations, schemas }: CatalogSnapshot,
  ref: RelationRef,
  engine: Engine,
): Relation {
  const table = `${ref.schema}.${ref.name}`
  const relation = relations.find(({ schema, name }) => schema === ref.schema && name === ref.name)
  if (relation === undefined) {
    throw new RefusedError(`${table} no longer exists. Nothing was imported.`)
  }
  if (relation.kind === "view" || relation.kind === "materialized-view") {
    throw new RefusedError(`${table} is a view. Open the table to import into, then try again.`)
  }
  if (schemas.some(({ name, system }) => system && name === ref.schema)) {
    throw new RefusedError(`${table} belongs to ${engine.name} itself. Nothing was imported.`)
  }
  return relation
}

function confirmSkipped(
  app: App,
  file: string,
  table: string,
  unknown: readonly string[],
): Promise<boolean> {
  const one = unknown.length === 1
  return confirm(app, {
    title: "Columns to skip",
    message: `${file} has ${plural(unknown.length, "column")} that ${one ? "is" : "are"} not in ${table}: ${unknown.join(", ")}. Go on without ${one ? "it" : "them"}?`,
    yes: "Skip",
  })
}

/** Says that the import is not all-or-nothing, for a table that cannot undo what was written. */
function withoutRollback({ withoutRollback: storage }: Relation): string[] {
  return (storage ?? null) === null
    ? []
    : [
        `${storage} cannot undo what it wrote in this table: if a row is refused, those before it stay.`,
      ]
}

/** Says what becomes of the columns that the preview does not show. */
function otherColumns(
  relation: Relation,
  columns: readonly Column[],
  skipped: readonly string[],
  missing: readonly string[],
): string[] {
  const written = columns.map(({ name }) => name)
  const others = relation.columns
    .filter(({ name, generated }) => !generated && !written.includes(name))
    .map(({ name }) => name)
    .filter((name) => !missing.includes(name))
  return [
    ...(skipped.length > 0 ? [`Skipped in the file: ${skipped.join(", ")}.`] : []),
    ...(others.length > 0 ? [`Left to their default: ${others.join(", ")}.`] : []),
    ...(missing.length > 0
      ? [
          `Not in the file, but the table needs a value: ${missing.join(", ")}. The import fails unless a trigger gives it.`,
        ]
      : []),
  ]
}

function progressLabel(done: number, total: number): string {
  return `Importing ${count(done)} of ${plural(total, "row")}`
}

function problemSentence({ row, column, message }: CellProblem, found: number): string {
  const others =
    found === 1 ? "" : ` ${plural(found - 1, "other value")} cannot be imported either.`
  return `Row ${row}, column ${column}: ${message}${others}`
}

function failureSentence(failure: ImportFailure): string {
  const { firstRow, lastRow, column, message, written = 0 } = failure
  const row =
    firstRow === lastRow
      ? `Row ${count(firstRow)}`
      : `One of the rows ${count(firstRow)} to ${count(lastRow)}`
  const place = column === null ? row : `${row}, column ${column}`
  const outcome =
    written === 0
      ? "Nothing was written."
      : `The table cannot undo what was written: the first ${plural(written, "row")} of the file stayed. Remove ${written === 1 ? "it" : "them"} from the file before you import the rest.`
  return `${place}: ${message} ${outcome}`
}

function count(value: number): string {
  return formatNumber(value, 0)
}

function plural(value: number, noun: string): string {
  return `${count(value)} ${noun}${value === 1 ? "" : "s"}`
}
