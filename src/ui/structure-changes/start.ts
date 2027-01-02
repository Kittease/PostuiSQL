// How a change of a table starts: what refuses it before a form opens, and the form that leads to the
// review of its SQL.
import type {
  CatalogSnapshot,
  Relation,
  RelationRef,
  StructureChange,
  TableParts,
} from "../../core/index.ts"
import { relationKey } from "../../db/relations.ts"
import { engineOf } from "../../engines/index.ts"
import { notify } from "../actions.ts"
import { busy } from "../busy.ts"
import { mayEdit } from "../capability.ts"
import {
  type FormField,
  type FormNote,
  type FormValues,
  form,
  openedDialog,
} from "../components/dialog.ts"
import type { App } from "../panel.ts"
import type { AppState } from "../state.ts"
import { type ChangeBase, openStructureReview, tableName } from "./structure-review.ts"

/** Why no form can open now, or null. Without a table, for a new one. */
function problemOf(state: AppState, relation: RelationRef | null): string | null {
  const { session, run, report, queue } = state
  const { connection } = session
  if (connection === null) {
    return "Not connected. Press Enter on a profile, then change its tables."
  }
  const engine = engineOf(connection.target)
  if (engine.structure === null) {
    return `The tables of ${engine.name} cannot be changed from forms. Write the statement in the SQL panel.`
  }
  if (run.running) {
    return "A statement is still running. Cancel it first, or wait for it to end."
  }
  // A report has transactions of its own, which end by themselves.
  if (connection.transactionState !== "idle" && report.refreshing === 0) {
    const { commit, rollback } = engine.dialect.transaction
    return `A transaction is open. Run ${commit} or ${rollback} before you change a table.`
  }
  if (relation === null) {
    return null
  }
  const key = relationKey(relation)
  const queued = queue.changes.filter((change) => relationKey(change.relation) === key).length
  if (queued === 0) {
    return null
  }
  return queued === 1
    ? `1 change of ${tableName(relation)} is queued. Apply or discard it first.`
    : `${queued} changes of ${tableName(relation)} are queued. Apply or discard them first.`
}

/** Finds a table to change. Gives a sentence when it is not there, or when no form can change it. */
function findTable(
  { relations, schemas }: CatalogSnapshot,
  { schema, name }: RelationRef,
): Relation | string {
  const found = relations.find((one) => one.schema === schema && one.name === name)
  if (found === undefined) {
    return `${tableName({ schema, name })} is not among the tables that were read. Read them again, then start again.`
  }
  const isTable = found.kind === "table" || found.kind === "partitioned-table"
  return isTable && !schemas.some((one) => one.name === schema && one.system)
    ? found
    : "The forms only change tables. Write the statement in the SQL panel."
}

/**
 * Gives what a change is made from, or tells why it cannot be made now: every form starts here.
 * `open` is called at once for a new table, and otherwise once the table is read.
 *
 * @param relation the table to change, or null for a new one.
 */
export function startChange(
  app: App,
  relation: RelationRef | null,
  open: (base: ChangeBase) => void,
): void {
  const { state, services } = app
  /** What a change is made from, without its table, or null when the user was told why not. */
  const check = (): ChangeBase | null => {
    if (!mayEdit(state)) {
      return null
    }
    const problem = problemOf(state, relation)
    const { connection, connectionId } = state.session
    const rules = connection === null ? null : engineOf(connection.target).structure
    if (problem !== null || connection === null || rules === null) {
      notify(state, problem ?? "", "warning")
      return null
    }
    const offers = rules.offers(connection.server)
    return { connection, connectionId, rules, offers, table: null }
  }
  const base = check()
  if (base === null) {
    return
  }
  if (relation === null) {
    open(base)
    return
  }
  const { connection, connectionId, rules, offers } = base
  // The rows on the screen must not keep the connection busy.
  state.grid?.stopCounting()
  app.run(async () => {
    const label = `Reading ${tableName(relation)}`
    const table = await busy(app, { label, cancellable: false }, async () => {
      // While it is read again, the service still gives the one from before the last change.
      const snapshot = await (state.schema.reading
        ? services.catalog.refresh(connection)
        : services.catalog.snapshot(connection))
      const found = findTable(snapshot, relation)
      if (typeof found === "string") {
        return found
      }
      const detail = await services.catalog.detail(connection, relation)
      const key = relationKey(relation)
      const foreignKeys = snapshot.foreignKeys.filter(
        ({ from, to }) => relationKey(from) === key || relationKey(to) === key,
      )
      const parts: TableParts = { relation: found, detail, foreignKeys }
      return parts
    })
    // The keys worked meanwhile: another form can be open, or a row of the table queued.
    const isElsewhere = state.session.connectionId !== connectionId
    if (isElsewhere || openedDialog(state) !== null || state.structureReview !== null) {
      return
    }
    if (typeof table === "string") {
      notify(state, table, "warning")
    } else if (check() !== null) {
      open({ connection, connectionId, rules, offers, table })
    }
  })
}

/** A form that asks what to change. */
export interface ChangeForm {
  readonly title: string
  readonly message: string
  readonly fields: readonly FormField[]
  /** What the values ask for, or null when they change nothing. */
  readonly changeOf: (values: FormValues) => StructureChange | null
}

/** Opens a form, then the review of its SQL, whose `Esc` opens the form again as it was filled. */
export function openChangeForm(app: App, base: ChangeBase, asked: ChangeForm): void {
  askAgain(app, base, asked, {}, null)
}

function askAgain(
  app: App,
  base: ChangeBase,
  asked: ChangeForm,
  filled: FormValues,
  note: FormNote | null,
): void {
  const { title, message, fields, changeOf } = asked
  app.run(async () => {
    const values = await form(app, { title, message, fields, values: filled, note })
    if (values === null) {
      return
    }
    const change = changeOf(values)
    if (change === null) {
      notify(app.state, "Nothing was changed in the form, so there is no SQL to run.")
      return
    }
    openStructureReview(app, base, change, (why) => askAgain(app, base, asked, values, why))
  })
}
