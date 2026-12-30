// The keys of the schema panel. Those that move, fold, search and open are the ones of every list.
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { refreshSchema, toggleSystemSchemas } from "./schema.ts"

/** The actions of the schema panel. */
export function schemaActions(app: App): readonly Action[] {
  const { state } = app
  return [
    {
      id: "schema.refresh",
      description: "read the schemas and tables again",
      hint: { label: "refresh", when: () => state.session.connection !== null },
      bindings: [{ context: "panel:schema", keys: "R" }],
      run: () => refreshSchema(app),
    },
    {
      id: "schema.toggle-system",
      description: "show or hide the system schemas",
      hint: { label: "system schemas", when: () => state.schema.snapshot !== null },
      bindings: [{ context: "panel:schema", keys: "." }],
      run: () => toggleSystemSchemas(state),
    },
  ]
}
