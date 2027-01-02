// What follows a change of structure: everything that showed the table as it was learns of it, and the
// history keeps the statements.
import type { RelationRef, StructureChange, StructurePlan, TableParts } from "../../core/index.ts"
import { relationKey } from "../../db/relations.ts"
import { focusPanel, openObject } from "../actions.ts"
import { contentOf, makeScratch, nameOf, removeBuffer } from "../buffers/buffers.ts"
import { dialectOf } from "../engine.ts"
import { wasTyped } from "../filter/typed.ts"
import type { HistoryOutcome } from "../history/entries.ts"
import { recordStatement } from "../history/record.ts"
import type { App } from "../panel.ts"
import { readSchemaAgain } from "../panels/schema.ts"
import { closeContent, oneLine, withdrawRows } from "../run/run.ts"
import type { AppState } from "../state.ts"

/** The section of the Structure tab where a change adds a row or renames one, or null. */
function sectionOf(change: StructureChange): string | null {
  switch (change.kind) {
    case "add-column":
      return "columns"
    case "change-column":
      return change.to.name === null ? null : "columns"
    case "add-index":
      return "indexes"
    case "add-constraint":
      return change.constraint.kind === "foreign-key" ? "foreign-keys" : "constraints"
    default:
      return null
  }
}

/**
 * Takes the rows of a table away from every buffer. When the table no longer has its name, its own
 * buffer closes, or becomes a scratch query when something was typed in it.
 *
 * @param section where the cursor of its Structure tab finds what is new, or null.
 * @returns whether the buffer of the table was on the screen.
 */
function leaveRows(
  app: App,
  { relation, oid }: { readonly relation: RelationRef; readonly oid: number },
  isGone: boolean,
  section: string | null,
): boolean {
  const { state } = app
  const key = relationKey(relation)
  const name = nameOf({ kind: "table", relation })
  const message = isGone
    ? `${name} no longer exists. Change the SQL to read other rows.`
    : `${name} has changed. R reads its rows again.`
  const isReport = state.report.opened !== null
  const { active } = state.buffers
  let wasShown = false
  for (const buffer of state.buffers.list) {
    const { open, editor, filter, results, structure } = contentOf(state, buffer)
    const isOwn = open?.kind === "table" && relationKey(open.relation) === key
    const isShown = buffer.id === active
    wasShown ||= isOwn && isShown && !isReport
    if (isOwn && isGone) {
      // Closing the one that a report hides would close the report.
      if (!wasTyped(editor, filter, dialectOf(state)) && !(isShown && isReport)) {
        const closed = removeBuffer(state, buffer.id)
        if (closed !== null) {
          closeContent(app, closed)
        }
        continue
      }
      makeScratch(state, buffer.id)
    } else if (isOwn) {
      structure.seek = section
    }
    if (results.at(-1)?.fields.some(({ tableOid }) => tableOid === oid) === true) {
      withdrawRows(app, buffer, message)
    }
  }
  return wasShown
}

/** Opens a table that has just got its name. Its rows are read when the Results tab is shown. */
function openNamed(app: App, relation: RelationRef, isNew: boolean): void {
  const { state } = app
  const { schema, name } = relation
  // Without it, the catalog could not be read, or the server wrote the name in another way.
  const exists = state.schema.snapshot?.relations.some(
    (one) => one.schema === schema && one.name === name,
  )
  if (exists !== true) {
    return
  }
  if (openObject(state, { kind: "table", relation })) {
    const shown = state.buffers.list.find(({ id }) => id === state.buffers.active)
    if (shown !== undefined) {
      const text = `${nameOf(state.open)} has changed. R reads its rows again.`
      withdrawRows(app, shown, text)
    }
  }
  if (isNew) {
    state.tab = "structure"
    focusPanel(state, "results")
  }
}

/** What would be disturbed if something else was shown. */
function placeOf({ session, buffers, focus, dialogs, structureReview }: AppState): string {
  const isCovered = dialogs.length > 0 || structureReview !== null
  return `${session.connectionId} ${buffers.active} ${focus} ${isCovered}`
}

/**
 * Makes the app follow a change of a table, which can have failed after it changed something.
 *
 * @param table the table as it was, or null for a new one.
 * @param isDone false when nobody knows what was changed: no buffer is then closed nor opened.
 */
export function followChange(
  app: App,
  change: StructureChange,
  table: TableParts | null,
  isDone: boolean,
): void {
  const { state } = app
  const { kind, relation } = change
  // Undo or redo could bring back a change to a column that is gone. What is queued stays.
  state.queue.settle(new Set<string>())
  let wasShown = false
  if (table !== null) {
    const isGone = isDone && (kind === "drop-table" || kind === "rename-table")
    const { oid } = table.relation
    wasShown = leaveRows(app, { relation, oid }, isGone, isDone ? sectionOf(change) : null)
  }
  const named =
    !isDone || (kind !== "create-table" && !wasShown)
      ? null
      : change.kind === "rename-table"
        ? { schema: relation.schema, name: change.name }
        : kind === "create-table"
          ? { schema: relation.schema, name: relation.name }
          : null
  const place = placeOf(state)
  app.run(async () => {
    await readSchemaAgain(app)
    // The keys worked meanwhile: the user may be elsewhere.
    if (named !== null && placeOf(state) === place) {
      openNamed(app, named, kind === "create-table")
    }
  })
}

/** How a plan ended. */
export interface ChangeEnd {
  /** When it started, by the clock of the services. */
  readonly at: number
  readonly outcome: HistoryOutcome
  /** What the server said, or an empty text. */
  readonly reason: string
  /** As in `StructureFailure`. */
  readonly kept: number
  readonly statement: number | null
}

/**
 * Keeps in the history the statements that changed something, and the one that stopped the plan. What
 * was undone with it, the settings and the transaction are left out.
 */
export async function recordChange(app: App, plan: StructurePlan, end: ChangeEnd): Promise<void> {
  const { at, outcome, reason, kept, statement } = end
  const durationMs = Math.round(app.services.clock.now() - at)
  const changing = plan.statements.filter(({ changes }) => changes)
  const stays = outcome === "done" ? changing.length : kept
  for (const { sql } of changing.slice(0, stays)) {
    // As the server names it: `ALTER TABLE`.
    const detail = /^\w+(?: UNIQUE)? \w+/i.exec(sql)?.[0] ?? ""
    await recordStatement(app, { at, durationMs, outcome: "done", detail, sql })
  }
  if (outcome !== "done") {
    const failed = statement === null ? undefined : plan.statements.at(statement)
    // A setting or the commit can fail too: the change is then what did not work.
    const stopped = failed?.changes === true ? failed : changing.at(stays)
    if (stopped !== undefined) {
      const { sql } = stopped
      await recordStatement(app, { at, durationMs, outcome, detail: oneLine(reason), sql })
    }
  }
}
