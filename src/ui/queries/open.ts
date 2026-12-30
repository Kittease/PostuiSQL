// Opening what the Queries panel lists.
import { visible } from "../../core/index.ts"
import { openSnippet } from "../open-snippet.ts"
import type { App } from "../panel.ts"
import { openReport } from "../report/report.ts"
import { loadQueries, tellMistakes } from "./files.ts"
import type { QueryEntry } from "./queries.state.ts"

/** Opens a snippet in its buffer or a report in place of it, as its file is now. */
export async function openEntry(app: App, { kind, scope, name }: QueryEntry): Promise<void> {
  if (kind === "report") {
    await openReport(app, { scope, name })
    return
  }
  await loadQueries(app)
  const snippet = app.state.queries.snippets.find((one) => one.scope === scope && one.name === name)
  if (snippet === undefined) {
    throw new Error(`The file ${visible(name)}.sql is gone or cannot be read.`)
  }
  openSnippet(app, snippet)
  tellMistakes(app, { scope, name })
}
