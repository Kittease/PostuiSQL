// What a connection behind asks, leaves open and waits to do, and the one question before quitting.
import { computedField } from "../../../src/core/fakes/index.ts"
import type { Report } from "../../../src/core/index.ts"
import { focusPanel, openObject } from "../../../src/ui/actions.ts"
import { confirm } from "../../../src/ui/components/dialog.ts"
import type { App } from "../../../src/ui/panel.ts"
import { openReport } from "../../../src/ui/report/report.ts"
import { openTwoConnections } from "../../helpers/two-connections.ts"
import type { UiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "left: shop-prod still has a transaction open. Run COMMIT or ROLLBACK there, since others can wait for it.",
  "left again: nothing",
  "asked: shop-prod asks a question. 2gs goes to it.",
  "answered: 0",
  "answered: 1",
  "refreshed: 1",
  "refreshed: 2",
  "stops: 1, ROLLBACK, ROLLBACK, queued: 0 0",
]

const report: Report = {
  scope: "repo",
  name: "numbers",
  title: "Numbers",
  refreshSeconds: 60,
  params: [],
  blocks: [
    {
      title: "",
      source: { kind: "sql", sql: "select 7" },
      chart: { type: "value", x: null, y: ["n"], series: null, decimals: null },
      row: 1,
      width: 1,
    },
  ],
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    ui.press(key)
    await ui.settle()
  }
}

/** What is said on the screen first. */
const told = ({ state }: App) => state.notifications.at(0)?.message ?? "nothing"

/** Lets the time of the messages pass. */
function wait(ui: UiTest): void {
  for (let count = 0; count < 5; count++) {
    ui.advance(10_000)
  }
}

async function runText(ui: UiTest, app: App, sql: string): Promise<void> {
  openObject(app.state, { kind: "query", title: "scratch" }, sql)
  focusPanel(app.state, "sql")
  await press(ui, "enter")
}

export async function run(): Promise<void> {
  const { ui, first, second } = await openTwoConnections(100, 30)
  const { connections, config, shop } = ui.services
  config.reports.items = [report]
  shop.respond("select 7", { fields: [computedField("n", 23)], rows: [["7"]] })

  await runText(ui, second, "begin")
  await press(ui, "g", "s")
  console.log(`left: ${told(first)}`)
  wait(ui)
  await press(ui, "g", "s", "g", "s")
  console.log(`left again: ${told(first)}`)

  let answered = 0
  second.run(async () => {
    await confirm(second, { title: "Overwrite the file?", message: "It exists." })
    answered++
  })
  ui.terminal.settle()
  console.log(`asked: ${told(first)}`)
  console.log(ui.screen())
  await press(ui, "y")
  console.log(`answered: ${answered}`)
  await press(ui, "2", "g", "s", "y")
  console.log(`answered: ${answered}`)

  await runText(ui, second, "commit")
  second.run(() => openReport(second, { scope: "repo", name: "numbers" }))
  await ui.settle()
  const refreshed = () => {
    const sent = connections.opened[1]?.statements.filter((sql) => sql.includes("select 7")) ?? []
    console.log(`refreshed: ${sent.length}`)
  }
  await press(ui, "g", "s")
  ui.advance(60_000)
  await ui.settle()
  refreshed()
  await press(ui, "g", "s")
  refreshed()
  await press(ui, "escape")

  for (const app of [first, second]) {
    app.workspaces.show(app.id)
    await runText(ui, app, "begin")
    openObject(app.state, { kind: "query", title: "mine" }, "")
    app.state.editor.vim.replaceText("select 1")
    app.state.queue.insert({ schema: "public", name: "orders" })
  }
  focusPanel(second.state, "results")
  await press(ui, "q")
  console.log(ui.screen())
  await press(ui, "k", "enter")
  const last = connections.opened.map(({ statements }) => statements.at(-1)).join(", ")
  const queued = `${first.state.queue.changes.length} ${second.state.queue.changes.length}`
  console.log(`stops: ${ui.stops()}, ${last}, queued: ${queued}`)
  ui.app.detach()
  await ui.app.idle()
}
