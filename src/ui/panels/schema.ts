// The tree of the schema panel: reading the catalog of the connection, and laying it out.
import { type CatalogSnapshot, type Relation, type Schema, visible } from "../../core/index.ts"
import { relationKey } from "../../db/relations.ts"
import { notify } from "../actions.ts"
import { busy } from "../busy.ts"
import { createList, type ListItem, setItems } from "../components/list.ts"
import type { App } from "../panel.ts"
import { sentence } from "../session.ts"
import type { AppState } from "../state.ts"
import type { SchemaState } from "./schema.state.ts"

/** No relation can have it: a name with a space is between quotes in its key. */
function schemaId(name: string): string {
  return `schema ${name}`
}

/** The same after the relation is dropped and created again, unlike its OID. */
function relationId({ schema, name }: Relation): string {
  return relationKey({ schema, name })
}

/** The schemas to list: those of the search path first, since they are the ones in daily use. */
function listedSchemas({ schemas, searchPath }: CatalogSnapshot, system: boolean): Schema[] {
  const listed = schemas.filter((schema) => system || !schema.system)
  const isFirst = ({ name, system: ofServer }: Schema) => !ofServer && searchPath.includes(name)
  return [...listed.filter(isFirst), ...listed.filter((schema) => !isFirst(schema))]
}

/** Lays out what was read again. The cursor and the folds stay where they are. */
function layTree(panel: SchemaState): void {
  const { snapshot } = panel
  if (snapshot === null) {
    return
  }
  const bySchema = new Map<string, Relation[]>()
  for (const relation of snapshot.relations) {
    const others = bySchema.get(relation.schema)
    if (others === undefined) {
      bySchema.set(relation.schema, [relation])
    } else {
      others.push(relation)
    }
  }
  const items: ListItem[] = []
  const relations: (Relation | null)[] = []
  for (const { name } of listedSchemas(snapshot, panel.system)) {
    items.push({ id: schemaId(name), label: visible(name), kind: "branch", depth: 0 })
    relations.push(null)
    for (const relation of bySchema.get(name) ?? []) {
      const label = visible(relation.name)
      items.push({ id: relationId(relation), label, kind: "item", depth: 1 })
      relations.push(relation)
    }
  }
  panel.relations = relations
  setItems(panel.list, items)
}

/** Empties the panel, and forgets what is still being read. */
function clear(state: AppState): void {
  const { schema: panel } = state
  if (state.focus === "schema" && state.dialogs.length === 0) {
    // A search being typed in this tree would keep the keys.
    state.searching = null
  }
  panel.reads++
  panel.reading = false
  panel.status = "disconnected"
  panel.snapshot = null
  panel.list = createList()
  panel.relations = []
}

/** Reads the catalog of the connection, and shows it unless the connection changed meanwhile. */
async function read(app: App, again: boolean): Promise<void> {
  const { state, services } = app
  const { schema: panel, session } = state
  const { connection } = session
  if (connection === null) {
    return
  }
  panel.reads++
  const id = panel.reads
  panel.reading = true
  if (panel.snapshot === null) {
    panel.status = "loading"
  }
  try {
    // The catalog takes no signal: this cannot be cancelled.
    const snapshot = await busy(app, { label: "Reading the tables", cancellable: false }, () =>
      again ? services.catalog.refresh(connection) : services.catalog.snapshot(connection),
    )
    if (id !== panel.reads) {
      return
    }
    if (panel.snapshot === null) {
      // There are hundreds of relations in them: they are unfolded on demand.
      for (const { name, system } of snapshot.schemas) {
        if (system) {
          panel.list.folded.add(schemaId(name))
        }
      }
    }
    panel.reading = false
    panel.snapshot = snapshot
    panel.status = "ready"
    layTree(panel)
  } catch (error) {
    // An earlier read fails when its connection is closed: nobody waits for it any more.
    if (id === panel.reads) {
      panel.reading = false
      panel.status = panel.snapshot === null ? "failed" : "ready"
      notify(state, `The tables could not be read. ${sentence(error)}`, "error")
    }
  }
}

/** Shows the catalog of the connection there is now, or nothing without one. */
export function followSchema(app: App): void {
  clear(app.state)
  if (app.state.session.connection !== null) {
    app.run(() => read(app, false))
  }
}

/** Reads the catalog again, to see what changed since. Does nothing while it is being read. */
export function refreshSchema(app: App): void {
  const { schema: panel, session } = app.state
  if (session.connection === null) {
    notify(app.state, "Not connected. Connect to a profile to see its tables.")
  } else if (!panel.reading) {
    app.run(() => read(app, true))
  }
}

/**
 * Reads the catalog again after something changed in it, even while it is being read: that read may
 * have been sent before the change. Never rejects: the user is told when it fails.
 */
export async function readSchemaAgain(app: App): Promise<void> {
  await read(app, true)
}

/** Shows the schemas of the engine itself, or hides them. */
export function toggleSystemSchemas({ schema: panel }: AppState): void {
  panel.system = !panel.system
  layTree(panel)
}
