// Opening what the Queries panel lists.
import { openSnippet } from "../open-snippet.ts"
import type { App } from "../panel.ts"
import { openReport } from "../report/report.ts"
import { readSnippet, tellMistakes } from "./files.ts"
import type { QueryEntry } from "./queries.state.ts"

/** Opens a snippet in its buffer or a report in place of it, as its file is now. */
export async function openEntry(app: App, { kind, scope, name }: QueryEntry): Promise<void> {
  if (kind === "report") {
    await openReport(app, { scope, name })
    return
  }
  openSnippet(app, await readSnippet(app, { scope, name }))
  tellMistakes(app, { scope, name })
}
