// The keys of the Queries panel. Those that move, fold, search and open are the ones of every list,
// and the one that creates a report is with those that change it.
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { copySnippet, createSnippet, deleteEntry, renameEntry } from "./manage.ts"
import { currentEntry } from "./tree.ts"

/** The actions on the snippets, and on the files under the cursor. */
export function queriesActions(app: App): readonly Action[] {
  const onFile = () => {
    const kind = currentEntry(app.state)?.kind
    return kind === "snippet" || kind === "report"
  }
  const onSnippet = () => currentEntry(app.state)?.kind === "snippet"
  return [
    {
      id: "queries.new-snippet",
      description: "create a snippet",
      hint: { label: "new" },
      bindings: [{ context: "panel:queries", keys: "n" }],
      run: () => app.run(() => createSnippet(app)),
    },
    {
      id: "queries.copy",
      description: "copy the SQL of the snippet",
      hint: { label: "copy", when: onSnippet },
      bindings: [{ context: "panel:queries", keys: "y" }],
      run: () => app.run(() => copySnippet(app)),
    },
    {
      id: "queries.rename",
      description: "rename the snippet or the report",
      hint: { label: "rename", when: onFile },
      bindings: [{ context: "panel:queries", keys: "r" }],
      run: () => app.run(() => renameEntry(app)),
    },
    {
      id: "queries.delete",
      description: "delete the snippet or the report",
      hint: { label: "delete", when: onFile },
      bindings: [{ context: "panel:queries", keys: "dd" }],
      run: () => app.run(() => deleteEntry(app)),
    },
  ]
}
