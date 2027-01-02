// What the Structure tab is about, and reading it. The tab follows what is open: it is read when
// the tab is shown, and again after the catalog was.
import type { Connection, Field, RelationRef } from "../../core/index.ts"
import { visible } from "../../core/index.ts"
import { foreignKeysOf } from "../../db/catalog.ts"
import { relationKey } from "../../db/relations.ts"
import { engineOf, typesOf } from "../../engines/index.ts"
import { notify } from "../actions.ts"
import { explainError } from "../capability.ts"
import { createList, goToId, setItems } from "../components/list.ts"
import type { App } from "../panel.ts"
import { sentence } from "../session.ts"
import type { AppState } from "../state.ts"
import { Ddl } from "./ddl.ts"
import { relationLayout, resultLayout, type StructureLayout } from "./sections.ts"
import type { StructureState } from "./structure.state.ts"

/** The names of the tab in the contexts of the keymap: over its list, and over the SQL. */
export const structureComponent = "structure"
export const ddlComponent = "ddl"

/** What the tab has to show. */
interface Subject {
  readonly id: string
  /** The table, or null for the columns of a result. */
  readonly relation: RelationRef | null
  readonly fields: readonly Field[]
}

/** The columns of the last result, or none. */
export function resultFields({ run }: AppState): readonly Field[] {
  return run.results.at(-1)?.fields ?? []
}

/** Whether the last result has nothing of a table: it is then another query, typed since. */
function isElsewhere(state: AppState, { schema, name }: RelationRef): boolean {
  const fields = resultFields(state)
  const relation = state.schema.snapshot?.relations.find(
    (one) => one.schema === schema && one.name === name,
  )
  return (
    relation !== undefined &&
    fields.length > 0 &&
    fields.every(({ tableOid }) => tableOid !== relation.oid)
  )
}

/** The open table, unless the last statement read something else. Null when there is nothing. */
function subjectOf(state: AppState): Subject | null {
  const { open, session } = state
  if (open?.kind === "table" && session.connection !== null && !isElsewhere(state, open.relation)) {
    const { schema, name } = open.relation
    return { id: `table ${relationKey(open.relation)}`, relation: { schema, name }, fields: [] }
  }
  const fields = resultFields(state)
  if (fields.length === 0) {
    return null
  }
  const columns = fields.map((field) => [field.name, field.typeOid, field.typeModifier])
  return { id: `result ${JSON.stringify(columns)}`, relation: null, fields }
}

/** Whether the tab shows the SQL of a table in place of its parts. */
export function showsDdl({ structure }: AppState): boolean {
  return structure.showsDdl && structure.relation !== null
}

/** Empties the tab for another subject. */
function clear(state: AppState, subject: Subject | null): void {
  const { structure } = state
  if (state.focus === "results" && state.tab === "structure" && state.dialogs.length === 0) {
    // A search being typed in this list would keep the keys.
    state.searching = null
  }
  structure.subject = subject?.id ?? ""
  structure.relation = subject?.relation ?? null
  structure.status = subject === null ? "empty" : "loading"
  structure.error = ""
  structure.summary = ""
  structure.list = createList()
  structure.rows = []
  structure.seek = null
  structure.version = -1
  structure.ddl = null
  structure.ddlError = ""
  structure.ddlVersion = -1
}

function show(structure: StructureState, layout: StructureLayout, summary: string): void {
  structure.status = "ready"
  structure.error = ""
  structure.summary = summary
  structure.rows = layout.rows
  const { list, seek } = structure
  const before = list.items
  setItems(list, layout.items)
  if (seek !== null) {
    const added = layout.items.find(
      ({ id }) => id.startsWith(`${seek}:`) && !before.some((item) => item.id === id),
    )
    if (added !== undefined) {
      structure.seek = null
      if (before.length > 0) {
        goToId(list, added.id)
      }
    }
  }
}

function countColumns(count: number): string {
  return count === 1 ? "1 column" : `${count} columns`
}

/**
 * Shows what is open now, and reads what is missing. Call it when the tab is on the screen: nothing
 * is asked of the server for a tab that nobody looks at.
 */
export function followStructure(app: App): void {
  const { state } = app
  const { structure, schema, session, grid } = state
  const { connection } = session
  const subject = subjectOf(state)
  if ((subject?.id ?? "") !== structure.subject) {
    clear(state, subject)
    if (subject !== null && subject.relation === null && connection !== null) {
      const { fields } = subject
      const layout = resultLayout(fields, typesOf(connection))
      show(structure, layout, `result · ${countColumns(fields.length)}`)
    }
    app.redraw()
  }
  const { relation } = structure
  // While the catalog is read again, the service would still give the one from before.
  if (relation === null || connection === null || schema.reading) {
    return
  }
  if (structure.version !== schema.reads) {
    structure.version = schema.reads
    // The rows that the tab hides must not keep the connection busy.
    grid?.stopCounting()
    app.run(() => readParts(app, connection, relation))
  }
  if (structure.showsDdl && structure.ddlVersion !== schema.reads) {
    structure.ddlVersion = schema.reads
    grid?.stopCounting()
    app.run(() => readDdl(app, connection, relation))
  }
}

/** Reads the parts of a table, and shows them unless something else is open by then. */
async function readParts(app: App, connection: Connection, relation: RelationRef): Promise<void> {
  const { state, services } = app
  const { structure } = state
  const { subject, version } = structure
  const isCurrent = () => structure.subject === subject && structure.version === version
  try {
    const snapshot = await services.catalog.snapshot(connection)
    const detail = await services.catalog.detail(connection, relation)
    const { schema, name } = relation
    const found = snapshot.relations.find((one) => one.schema === schema && one.name === name)
    if (found === undefined) {
      throw new Error("It is newer than the tables that were read")
    }
    if (isCurrent()) {
      const layout = relationLayout(
        found,
        detail,
        foreignKeysOf(snapshot, relation),
        engineOf(connection.target),
      )
      const kind = found.kind.replace("-", " ")
      show(structure, layout, `${kind} · ${countColumns(found.columns.length)}`)
    }
  } catch (error) {
    if (isCurrent()) {
      structure.status = "failed"
      structure.error = sentence(explainError(state, error))
    }
  }
}

/** Reads the SQL of a table, and shows it unless something else is open by then. */
async function readDdl(app: App, connection: Connection, relation: RelationRef): Promise<void> {
  const { state, services } = app
  const { structure } = state
  const { subject, ddlVersion } = structure
  const isCurrent = () => structure.subject === subject && structure.ddlVersion === ddlVersion
  try {
    const text = await services.catalog.ddl(connection, relation)
    if (isCurrent()) {
      structure.ddlError = ""
      // The same text stays where it was scrolled to.
      if (structure.ddl?.text !== text) {
        structure.ddl = new Ddl(text, engineOf(connection.target))
      }
    }
  } catch (error) {
    if (isCurrent()) {
      structure.ddl = null
      structure.ddlError = sentence(explainError(state, error))
    }
  }
}

/** Tells why there is no SQL to show or to copy. */
function explainNoDdl(state: AppState): void {
  notify(state, "Only a table or a view has DDL. Open one to see how it is made.")
}

/** Shows the SQL that creates the table, or its parts again. */
export function toggleDdl({ state }: App): void {
  const { structure } = state
  if (structure.relation === null) {
    explainNoDdl(state)
  } else {
    structure.showsDdl = !structure.showsDdl
  }
}

/** Copies the SQL that creates the table: the one on the screen, or else as it is now. */
export function copyDdl(app: App): void {
  const { state, services } = app
  const { structure, session, grid } = state
  const { relation } = structure
  const { connection } = session
  if (relation === null || connection === null) {
    explainNoDdl(state)
    return
  }
  const shown = structure.showsDdl ? structure.ddl : null
  if (shown === null) {
    grid?.stopCounting()
  }
  app.run(async () => {
    const text = shown?.text ?? (await services.catalog.ddl(connection, relation))
    try {
      await services.clipboard.write(text)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`The DDL was not copied. The system clipboard failed: ${visible(reason)}`)
    }
    notify(state, `Copied the DDL of ${visible(relation.name)}.`, "success")
  })
}
