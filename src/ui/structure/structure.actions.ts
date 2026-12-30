// The keys of the Structure tab. Those that move in its list, search it and open a foreign key are
// the ones of every list.
import { scrollActions } from "../detail/scroll-keys.ts"
import type { Action, Binding } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { refreshSchema } from "../panels/schema.ts"
import { copyDdl, ddlComponent, structureComponent, toggleDdl } from "./structure.ts"

/** After the keys of the grid. */
export const order = 48

/** The bindings of some keys over the list and over the SQL. */
function inBoth(keys: string): Binding[] {
  return [
    { context: `component:${structureComponent}`, keys },
    { context: `component:${ddlComponent}`, keys },
  ]
}

/** The actions of the Structure tab. */
export function structureActions(app: App): readonly Action[] {
  const { state } = app
  const hasDdl = () => state.structure.relation !== null
  return [
    {
      id: "structure.toggle-ddl",
      description: "show the DDL of the table, or its parts",
      hint: { label: "DDL", when: hasDdl },
      bindings: inBoth("D"),
      run: () => toggleDdl(app),
    },
    {
      id: "structure.copy-ddl",
      description: "copy the DDL of the table",
      hint: { label: "copy DDL", when: hasDdl },
      bindings: inBoth("y"),
      run: () => copyDdl(app),
    },
    {
      id: "structure.refresh",
      description: "read the structure of the tables again",
      bindings: inBoth("R"),
      run: () => refreshSchema(app),
    },
    ...scrollActions({
      component: ddlComponent,
      noun: "the DDL",
      current: () => state.structure.ddl?.scroll ?? null,
    }),
  ]
}
