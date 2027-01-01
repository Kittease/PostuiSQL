// The commands that show the sizes, the roles and the grants of a server: each one writes a query of the
// engine in the SQL panel and runs it.
import type { AdminQuery, AdminRules } from "../../core/index.ts"
import { focusPanel, notify, openObject } from "../actions.ts"
import type { Command } from "../command-line/registry.ts"
import { engineOfSession } from "../engine.ts"
import type { App } from "../panel.ts"
import { runOpened } from "../run/run.ts"

/** The query of `:sizes` and the word after it, or null for a word that it does not know. */
function sizesOf({ sizes }: AdminRules, word: string): AdminQuery | null {
  switch (word) {
    case "":
    case "tables":
      return sizes.tables
    case "indexes":
      return sizes.indexes
    case "databases":
      return sizes.databases
    default:
      return null
  }
}

/**
 * Shows the rows of a query of the engine, in a new buffer that has the name of the command. Says why
 * when it cannot, and then changes nothing.
 */
function openQuery(app: App, name: string, { sql, missing }: AdminQuery): void {
  const { state } = app
  if (sql === null) {
    notify(state, missing, "warning")
    return
  }
  if (state.session.connection === null) {
    const message = `Not connected. Press Enter on a profile, then type :${name} again.`
    notify(state, message, "warning")
    return
  }
  if (state.run.running) {
    const message = "A statement is still running. Cancel it first, or wait for it to end."
    notify(state, message, "warning")
    return
  }
  openObject(state, { kind: "query", title: name }, `${sql};`)
  focusPanel(state, "results")
  runOpened(app)
}

/** `:sizes`, `:roles` and `:grants`, from any panel. */
export function adminCommands(app: App): readonly Command[] {
  const rules = () => engineOfSession(app.state.session).admin
  /** What the help says of a query that the engine may not have: the reason, when it has none. */
  const offer = ({ sql, missing }: AdminQuery) =>
    sql === null ? { argument: null, description: missing } : null
  return [
    {
      name: "sizes",
      argument: "[kind]",
      description: "show the largest tables, indexes or databases",
      run: (argument) => {
        const query = sizesOf(rules(), argument.toLowerCase())
        if (query === null) {
          const known = ":sizes tables, :sizes indexes or :sizes databases"
          notify(app.state, `:sizes does not know "${argument}". Type ${known}.`, "error")
          return
        }
        openQuery(app, "sizes", query)
      },
    },
    {
      name: "roles",
      description: "show the roles, and what they may do",
      offered: () => offer(rules().roles),
      run: () => openQuery(app, "roles", rules().roles),
    },
    {
      name: "grants",
      description: "show what each role may do on what",
      offered: () => offer(rules().grants),
      run: () => openQuery(app, "grants", rules().grants),
    },
  ]
}
